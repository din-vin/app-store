import type { Context } from 'hono'
import { env } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import { loadApps, type Permissions, type ProxyEnv } from './config'
import { resolveApp } from './store'
import { authorize } from './authorize'
import { getInstallationAccessToken } from './github-app'
import { oidcIssuer, verifyGithubOidcToken } from './oidc'
import { baseUrlFromHeaders } from '@/lib/base-url'
import { log, setSpanAttributes, withSpan } from '@/lib/telemetry'

/** RFC 8693 OAuth 2.0 Token Exchange identifiers. */
export const GRANT_TYPE_TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
export const TOKEN_TYPE_ID_TOKEN = 'urn:ietf:params:oauth:token-type:id_token'
export const TOKEN_TYPE_JWT = 'urn:ietf:params:oauth:token-type:jwt'
export const TOKEN_TYPE_ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token'

const SUBJECT_TOKEN_TYPES = new Set([TOKEN_TYPE_ID_TOKEN, TOKEN_TYPE_JWT])

type OAuthErrorCode = 'invalid_request' | 'unsupported_grant_type' | 'invalid_target' | 'server_error'

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' }

function oauthError(c: Context, status: 400 | 500 | 502, error: OAuthErrorCode, description: string) {
  setSpanAttributes({ 'gh_proxy.decision': 'deny', 'gh_proxy.deny_reason': description })
  return c.json({ error, error_description: description }, status, NO_STORE)
}

async function readParams(c: Context): Promise<Record<string, string>> {
  const type = c.req.header('content-type') ?? ''
  const body: unknown = type.includes('application/json')
    ? await c.req.json().catch(() => ({}))
    : await c.req.parseBody().catch(() => ({}))
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') params[key] = value
  }
  return params
}

function toScope(permissions: Permissions): string {
  return Object.keys(permissions)
    .sort()
    .map((name) => `${name}:${permissions[name]}`)
    .join(' ')
}

/**
 * POST /api/token — exchanges a GitHub Actions OIDC token (subject_token) for a
 * GitHub App installation access token, following RFC 8693. `audience` is the
 * numeric GitHub App ID to issue a token for.
 */
export async function tokenExchange(c: Context) {
  const envVars = env<ProxyEnv>(c)
  const params = await readParams(c)

  if (params.grant_type !== GRANT_TYPE_TOKEN_EXCHANGE) {
    return oauthError(c, 400, 'unsupported_grant_type', `grant_type must be ${GRANT_TYPE_TOKEN_EXCHANGE}`)
  }
  if (!params.subject_token) {
    return oauthError(c, 400, 'invalid_request', 'subject_token is required')
  }
  if (!SUBJECT_TOKEN_TYPES.has(params.subject_token_type ?? '')) {
    return oauthError(c, 400, 'invalid_request', `subject_token_type must be ${TOKEN_TYPE_ID_TOKEN}`)
  }
  if (params.requested_token_type && params.requested_token_type !== TOKEN_TYPE_ACCESS_TOKEN) {
    return oauthError(c, 400, 'invalid_request', `requested_token_type must be ${TOKEN_TYPE_ACCESS_TOKEN}`)
  }
  const appId = params.audience ?? ''
  if (!/^\d+$/.test(appId)) {
    return oauthError(c, 400, 'invalid_target', 'audience must be the numeric GitHub App ID')
  }
  setSpanAttributes({ 'gh_proxy.app_id': appId, 'gh_proxy.method': 'token_exchange' })

  const expectedAudience =
    (envVars.GITHUB_APPS ? loadApps(envVars).get(appId)?.audience : undefined) ??
    envVars.OIDC_AUDIENCE ??
    baseUrlFromHeaders(c.req.raw.headers)
  if (!expectedAudience) throw new HTTPException(500, { message: 'OIDC audience is not configured' })

  const claims = await verifyGithubOidcToken(params.subject_token, oidcIssuer(envVars), expectedAudience).catch(
    () => undefined,
  )
  if (!claims) {
    return oauthError(c, 400, 'invalid_request', 'subject_token is invalid, expired, or has the wrong audience')
  }
  setSpanAttributes({
    'github.oidc.repository': claims.repository,
    'github.oidc.workflow_ref': claims.job_workflow_ref,
    'github.oidc.run_id': claims.run_id,
    'github.oidc.sub': claims.sub,
  })

  const resolved = await withSpan('gh_proxy.resolve_app', { 'gh_proxy.app_id': appId }, () =>
    resolveApp(appId, envVars),
  )
  if (!resolved) return oauthError(c, 400, 'invalid_target', 'Unknown GitHub App')

  const decision = authorize(resolved.config, claims)
  if (!decision.ok) {
    log('warn', 'token exchange denied', { appId, reason: decision.reason, job_workflow_ref: claims.job_workflow_ref })
    return oauthError(c, 400, 'invalid_target', decision.reason)
  }

  let issued: { token: string; expiresAt: number }
  try {
    issued = await withSpan('gh_proxy.installation_token', { 'gh_proxy.app_id': appId }, () =>
      getInstallationAccessToken(resolved.config, resolved.privateKey, claims.repository, decision.grant),
    )
  } catch (err) {
    if (err instanceof HTTPException && err.status === 403) {
      return oauthError(c, 400, 'invalid_target', err.message)
    }
    if (err instanceof HTTPException) return oauthError(c, 502, 'server_error', err.message)
    throw err
  }

  setSpanAttributes({ 'gh_proxy.decision': 'allow' })
  return c.json(
    {
      access_token: issued.token,
      issued_token_type: TOKEN_TYPE_ACCESS_TOKEN,
      token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((issued.expiresAt - Date.now()) / 1000)),
      scope: toScope(decision.grant.permissions),
    },
    200,
    NO_STORE,
  )
}
