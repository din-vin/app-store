import { trace } from '@opentelemetry/api'
import { verifyWithJwks } from 'hono/utils/jwt/jwt'
import { configuredBaseUrl } from '@/lib/base-url'
import { currentTraceId, log, setSpanAttributes, withSpan } from '@/lib/telemetry'
import {
  ConfigError,
  DEFAULT_GITHUB_OIDC_ISSUER,
  loadApps,
  resolveApp,
  type AppConfig,
  type CallerFilter,
  type ProxyEnv,
  type TokenGrant,
} from '@/lib/github-app'
import type { AppKey } from '@/lib/app-key'
import { matchesWorkflowRef } from '@/lib/workflow-ref'
import { syncStoredApp } from '@/lib/app-owner-sync'

export type GithubOidcClaims = {
  iss: string
  sub: string
  aud: string | string[]
  repository: string
  repository_owner: string
  repository_id: string
  ref?: string
  workflow_ref?: string
  job_workflow_ref?: string
  environment?: string
  run_id?: string
  event_name?: string
  actor?: string
  exp: number
  iat: number
}

export const NUMERIC_ID = /^\d+$/
export const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' }

export const proxyEnv = () => process.env as ProxyEnv

type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_token'
  | 'unsupported_grant_type'
  | 'invalid_target'
  | 'access_denied'
  | 'server_error'

export function oauthError(status: 400 | 401 | 403 | 500 | 502, error: OAuthErrorCode, description: string) {
  setSpanAttributes({ 'gh_proxy.decision': 'deny', 'gh_proxy.deny_reason': description })
  const headers: Record<string, string> = { ...NO_STORE }
  if (status === 401) headers['www-authenticate'] = `Bearer error="${error}"`
  return Response.json({ error, error_description: description }, { status, headers })
}

/** Adds `x-trace-id` and turns unexpected errors into OAuth-style 500 responses. */
export function withErrorHandling<A extends unknown[]>(handler: (req: Request, ...rest: A) => Promise<Response>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    let res: Response
    try {
      res = await handler(req, ...rest)
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      trace.getActiveSpan()?.recordException(error)
      const misconfigured = error instanceof ConfigError
      log('error', misconfigured ? 'token service configuration error' : 'token service unexpected error', {
        error: error.message,
        stack: misconfigured ? undefined : error.stack,
      })
      res = Response.json(
        {
          error: 'server_error',
          error_description: misconfigured ? 'Service is misconfigured' : 'Internal error',
          trace_id: currentTraceId(),
        },
        { status: 500, headers: NO_STORE },
      )
    }
    const traceId = currentTraceId()
    if (traceId) res.headers.set('x-trace-id', traceId)
    return res
  }
}

export function bearerToken(req: Request): string | undefined {
  return /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1].trim()
}

export const normalizeAudience = (value: string) => value.replace(/\/+$/, '')

/**
 * This service's audience: OIDC_AUDIENCE, else the configured service URL. Never derived from request
 * headers, which a caller controls and could set to the audience of a token minted for another service.
 */
export function serviceAudience(_req: Request, env: ProxyEnv): string {
  const audience = env.OIDC_AUDIENCE ?? configuredBaseUrl()
  if (!audience) throw new ConfigError('OIDC audience is not configured')
  return audience
}

/** The `aud` the caller's OIDC token must carry for `appId`: the app's own audience, else the service audience. */
export function appAudience(req: Request, env: ProxyEnv, appId: string): string {
  return (env.GITHUB_APPS ? loadApps(env).get(appId)?.audience : undefined) ?? serviceAudience(req, env)
}

// ---------------------------------------------------------------------------
// GitHub Actions OIDC token verification
// ---------------------------------------------------------------------------

type JsonWebKeyWithKid = JsonWebKey & { kid?: string }

const JWKS_TTL_MS = 10 * 60 * 1000
const jwksCache = new Map<string, { keys: JsonWebKeyWithKid[]; expiresAt: number }>()

async function getJwks(issuer: string): Promise<JsonWebKeyWithKid[]> {
  const hit = jwksCache.get(issuer)
  if (hit && hit.expiresAt > Date.now()) return hit.keys

  const res = await fetch(`${issuer}/.well-known/jwks`, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error('Unable to fetch OIDC signing keys')
  const body = (await res.json()) as { keys?: JsonWebKeyWithKid[] }
  if (!Array.isArray(body.keys)) throw new Error('Invalid OIDC JWKS response')

  jwksCache.set(issuer, { keys: body.keys, expiresAt: Date.now() + JWKS_TTL_MS })
  return body.keys
}

/** Returns the verified claims, or undefined when the token is invalid, expired, or has the wrong audience. */
export async function verifyGithubOidcToken(
  token: string,
  env: ProxyEnv,
  audience: string,
): Promise<GithubOidcClaims | undefined> {
  const issuer = (env.OIDC_ISSUER || DEFAULT_GITHUB_OIDC_ISSUER).replace(/\/+$/, '')
  const keys = await getJwks(issuer)
  const claims = await verifyWithJwks(token, {
    keys,
    allowedAlgorithms: ['RS256'],
    verification: { iss: issuer, aud: audience },
  }).catch(() => undefined)
  if (!claims) return undefined

  const verified = claims as unknown as GithubOidcClaims
  setSpanAttributes({
    'github.oidc.repository': verified.repository,
    'github.oidc.workflow_ref': verified.job_workflow_ref,
    'github.oidc.run_id': verified.run_id,
    'github.oidc.sub': verified.sub,
  })
  return verified
}

// ---------------------------------------------------------------------------
// Workflow rules
// ---------------------------------------------------------------------------

export type AuthorizeResult = { ok: true; grant: TokenGrant } | { ok: false; reason: string }

/**
 * `job_workflow_ref` names the workflow file, which a reusable workflow shares with every repository
 * that calls it, so the calling `repository` must be allowed as well. By default only the account that
 * owns the workflow file qualifies.
 */
function callerAllowed(callers: CallerFilter, repository: string, jobWorkflowRef: string): boolean {
  if (callers === '*') return true
  const repo = repository.toLowerCase()
  if (callers === 'owner') return repo.split('/')[0] === jobWorkflowRef.split('/')[0].toLowerCase()
  return callers.some((pattern) => matchesWorkflowRef(repo, pattern.toLowerCase()))
}

/** The caller's `job_workflow_ref` must match a rule; that rule supplies the exact repositories and permissions. */
export function authorizeWorkflow(app: AppConfig, claims: GithubOidcClaims): AuthorizeResult {
  if (typeof claims.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(claims.repository)) {
    return { ok: false, reason: 'Token is missing a valid repository claim' }
  }
  if (typeof claims.repository_id !== 'string' || !NUMERIC_ID.test(claims.repository_id)) {
    return { ok: false, reason: 'Token is missing a valid repository_id claim' }
  }
  const ref = claims.job_workflow_ref
  if (typeof ref !== 'string') return { ok: false, reason: 'Token is missing the job_workflow_ref claim' }

  const rule =
    app.workflows.find((r) => r.jobWorkflowRef === ref) ??
    app.workflows.find((r) => matchesWorkflowRef(ref, r.jobWorkflowRef))
  if (!rule) return { ok: false, reason: 'Workflow is not allowed to use this GitHub App' }
  if (!rule.repositoryIds.includes(claims.repository_id)) {
    return { ok: false, reason: 'Repository ID is not allowed to run this workflow' }
  }
  if (!callerAllowed(rule.callers, claims.repository, ref)) {
    return { ok: false, reason: 'Repository is not allowed to run this workflow' }
  }
  return {
    ok: true,
    grant: {
      repositories: rule.repositories,
      permissions: rule.permissions,
      installations: rule.installations,
    },
  }
}

export type AuthorizedCaller =
  | { ok: true; claims: GithubOidcClaims; config: AppConfig; key: AppKey; grant: TokenGrant }
  | { ok: false; response: Response }

/** Verifies the OIDC token for `appId` and applies that app's workflow rules. */
export async function authorizeCaller(
  req: Request,
  env: ProxyEnv,
  appId: string,
  oidcToken: string,
  invalidTokenStatus: 400 | 401,
): Promise<AuthorizedCaller> {
  const claims = await verifyGithubOidcToken(oidcToken, env, appAudience(req, env, appId))
  if (!claims) {
    return {
      ok: false,
      response: oauthError(
        invalidTokenStatus,
        invalidTokenStatus === 401 ? 'invalid_token' : 'invalid_request',
        'OIDC token is invalid, expired, or has the wrong audience',
      ),
    }
  }

  const resolve = () => withSpan('gh_proxy.resolve_app', { 'gh_proxy.app_id': appId }, () => resolveApp(appId, env))
  const deny = (reason: string): AuthorizedCaller => {
    log('warn', 'token service denied', { appId, reason, job_workflow_ref: claims.job_workflow_ref })
    return { ok: false, response: oauthError(403, 'access_denied', reason) }
  }

  // Any valid GitHub Actions token reaches this point, so unauthorized callers must not trigger GitHub calls for the app.
  const stored = await resolve()
  if (!stored) return { ok: false, response: oauthError(400, 'invalid_target', 'Unknown GitHub App') }
  const first = authorizeWorkflow(stored.config, claims)
  if (!first.ok) return deny(first.reason)

  // Refresh ownership and permissions from GitHub, then decide again against the rules that remain.
  await syncStoredApp(appId)
  const resolved = await resolve()
  if (!resolved) return { ok: false, response: oauthError(400, 'invalid_target', 'Unknown GitHub App') }
  const decision = authorizeWorkflow(resolved.config, claims)
  if (!decision.ok) return deny(decision.reason)
  return { ok: true, claims, config: resolved.config, key: resolved.key, grant: decision.grant }
}
