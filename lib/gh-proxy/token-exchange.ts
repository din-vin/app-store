import type { Context } from 'hono'
import { env } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import { loadApps, type AppConfig, type Permissions, type ProxyEnv } from './config'
import { listAppIds, resolveApp } from './store'
import { authorize } from './authorize'
import { getInstallationAccessToken, listInstallations } from './github-app'
import { oidcIssuer, verifyGithubOidcToken, type GithubOidcClaims } from './oidc'
import { baseUrlFromHeaders } from '@/lib/base-url'
import { log, setSpanAttributes, withSpan } from '@/lib/telemetry'

/** RFC 8693 OAuth 2.0 Token Exchange identifiers. */
export const GRANT_TYPE_TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
export const TOKEN_TYPE_ID_TOKEN = 'urn:ietf:params:oauth:token-type:id_token'
export const TOKEN_TYPE_JWT = 'urn:ietf:params:oauth:token-type:jwt'
export const TOKEN_TYPE_ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token'

const SUBJECT_TOKEN_TYPES = new Set([TOKEN_TYPE_ID_TOKEN, TOKEN_TYPE_JWT])

type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_token'
  | 'unsupported_grant_type'
  | 'invalid_target'
  | 'access_denied'
  | 'server_error'

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' }

function oauthError(c: Context, status: 400 | 401 | 403 | 500 | 502, error: OAuthErrorCode, description: string) {
  setSpanAttributes({ 'gh_proxy.decision': 'deny', 'gh_proxy.deny_reason': description })
  const headers: Record<string, string> = { ...NO_STORE }
  if (status === 401) headers['www-authenticate'] = `Bearer error="${error}"`
  return c.json({ error, error_description: description }, status, headers)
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
    else if (typeof value === 'number') params[key] = String(value)
  }
  return params
}

function toScope(permissions: Permissions): string {
  return Object.keys(permissions)
    .sort()
    .map((name) => `${name}:${permissions[name]}`)
    .join(' ')
}

const NUMERIC_ID = /^\d+$/

/** The `aud` the caller's OIDC token must carry: the app's own audience, else this service's URL. */
function expectedAudience(c: Context, envVars: ProxyEnv, appId: string): string {
  const audience =
    (envVars.GITHUB_APPS ? loadApps(envVars).get(appId)?.audience : undefined) ??
    envVars.OIDC_AUDIENCE ??
    baseUrlFromHeaders(c.req.raw.headers)
  if (!audience) throw new HTTPException(500, { message: 'OIDC audience is not configured' })
  return audience
}

type AuthorizedCaller =
  | { ok: true; claims: GithubOidcClaims; config: AppConfig; privateKey: string; grant: ReturnType<typeof grantOf> }
  | { ok: false; response: Response }

function grantOf(decision: Extract<ReturnType<typeof authorize>, { ok: true }>) {
  return decision.grant
}

/** Verifies the OIDC token for `appId` and applies the app's workflow rules. */
async function authorizeCaller(
  c: Context,
  envVars: ProxyEnv,
  appId: string,
  oidcToken: string,
  audience: string,
  invalidTokenStatus: 400 | 401,
): Promise<AuthorizedCaller> {
  const claims = await verifyGithubOidcToken(oidcToken, oidcIssuer(envVars), audience).catch(() => undefined)
  if (!claims) {
    return {
      ok: false,
      response: oauthError(
        c,
        invalidTokenStatus,
        invalidTokenStatus === 401 ? 'invalid_token' : 'invalid_request',
        'OIDC token is invalid, expired, or has the wrong audience',
      ),
    }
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
  if (!resolved) return { ok: false, response: oauthError(c, 400, 'invalid_target', 'Unknown GitHub App') }

  const decision = authorize(resolved.config, claims)
  if (!decision.ok) {
    log('warn', 'token service denied', { appId, reason: decision.reason, job_workflow_ref: claims.job_workflow_ref })
    return { ok: false, response: oauthError(c, 403, 'access_denied', decision.reason) }
  }
  return { ok: true, claims, config: resolved.config, privateKey: resolved.privateKey, grant: decision.grant }
}

/**
 * POST /api/token — RFC 8693 token exchange. Exchanges a GitHub Actions OIDC
 * token (`subject_token`) for a GitHub App installation access token.
 *
 * - `app_id` (required): the GitHub App ID.
 * - `installation_id` (optional): the installation to issue for. Defaults to the
 *   app's configured installation, else the installation on the calling repository.
 * - `audience` (optional): if sent, must equal the OIDC token's expected `aud`.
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
  const appId = params.app_id ?? ''
  if (!NUMERIC_ID.test(appId)) {
    return oauthError(c, 400, 'invalid_request', 'app_id must be the numeric GitHub App ID')
  }
  const installationParam = params.installation_id ?? ''
  if (installationParam && !NUMERIC_ID.test(installationParam)) {
    return oauthError(c, 400, 'invalid_request', 'installation_id must be a numeric installation ID')
  }
  const installationId = installationParam ? Number(installationParam) : undefined
  setSpanAttributes({
    'gh_proxy.app_id': appId,
    'gh_proxy.method': 'token_exchange',
    ...(installationId ? { 'gh_proxy.installation_id': installationId } : {}),
  })

  const audience = expectedAudience(c, envVars, appId)
  if (params.audience && params.audience.replace(/\/+$/, '') !== audience.replace(/\/+$/, '')) {
    return oauthError(c, 400, 'invalid_target', 'audience does not match this token service')
  }

  const caller = await authorizeCaller(c, envVars, appId, params.subject_token, audience, 400)
  if (!caller.ok) return caller.response

  let issued: { token: string; expiresAt: number }
  try {
    issued = await withSpan('gh_proxy.installation_token', { 'gh_proxy.app_id': appId }, () =>
      getInstallationAccessToken(caller.config, caller.privateKey, caller.claims.repository, caller.grant, installationId),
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
      scope: toScope(caller.grant.permissions),
    },
    200,
    NO_STORE,
  )
}

/**
 * GET /api/apps/:app_id/installations — lists the app's installations the
 * caller may request tokens for. Authenticated with the workflow's OIDC token
 * as a Bearer token; the same workflow rules as the token exchange apply.
 */
export async function listAppInstallations(c: Context) {
  const envVars = env<ProxyEnv>(c)
  const appId = c.req.param('app_id') ?? ''
  if (!NUMERIC_ID.test(appId)) {
    return oauthError(c, 400, 'invalid_request', 'app_id must be the numeric GitHub App ID')
  }
  setSpanAttributes({ 'gh_proxy.app_id': appId, 'gh_proxy.method': 'list_installations' })

  const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')
  if (!match) return oauthError(c, 401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')

  const caller = await authorizeCaller(c, envVars, appId, match[1].trim(), expectedAudience(c, envVars, appId), 401)
  if (!caller.ok) return caller.response

  try {
    const installations = await withSpan('gh_proxy.list_installations', { 'gh_proxy.app_id': appId }, () =>
      listInstallations(caller.config, caller.privateKey),
    )
    setSpanAttributes({ 'gh_proxy.decision': 'allow' })
    return c.json(installations, 200, NO_STORE)
  } catch (err) {
    if (err instanceof HTTPException) return oauthError(c, 502, 'server_error', err.message)
    throw err
  }
}

const normalizeAudience = (value: string) => value.replace(/\/+$/, '')

/**
 * GET /api/installations — every installation, across all configured apps,
 * that the calling workflow may request tokens for. Authenticated with the
 * workflow's OIDC token (`aud` = this service) as a Bearer token. Apps whose
 * rules deny the workflow, or that require a different audience, are omitted.
 */
export async function listAllInstallations(c: Context) {
  const envVars = env<ProxyEnv>(c)
  setSpanAttributes({ 'gh_proxy.method': 'list_all_installations' })

  const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')
  if (!match) return oauthError(c, 401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')

  const serviceAudience = envVars.OIDC_AUDIENCE ?? baseUrlFromHeaders(c.req.raw.headers)
  if (!serviceAudience) throw new HTTPException(500, { message: 'OIDC audience is not configured' })

  const claims = await verifyGithubOidcToken(match[1].trim(), oidcIssuer(envVars), serviceAudience).catch(
    () => undefined,
  )
  if (!claims) return oauthError(c, 401, 'invalid_token', 'OIDC token is invalid, expired, or has the wrong audience')
  setSpanAttributes({
    'github.oidc.repository': claims.repository,
    'github.oidc.workflow_ref': claims.job_workflow_ref,
    'github.oidc.run_id': claims.run_id,
  })

  const appIds = await listAppIds(envVars)
  const perApp = await Promise.all(
    appIds.map(async (appId) => {
      if (normalizeAudience(expectedAudience(c, envVars, appId)) !== normalizeAudience(serviceAudience)) return []
      const resolved = await resolveApp(appId, envVars)
      if (!resolved || !authorize(resolved.config, claims).ok) return []
      try {
        const installations = await withSpan('gh_proxy.list_installations', { 'gh_proxy.app_id': appId }, () =>
          listInstallations(resolved.config, resolved.privateKey),
        )
        return installations.map((installation) => ({
          app_id: appId,
          installation_id: installation.id,
          account: installation.account,
          repository_selection: installation.repository_selection,
          permissions: installation.permissions,
        }))
      } catch (err) {
        log('warn', 'listing installations failed', { appId, error: err instanceof Error ? err.message : String(err) })
        return []
      }
    }),
  )

  const installations = perApp.flat()
  setSpanAttributes({ 'gh_proxy.decision': 'allow', 'gh_proxy.installation_count': installations.length })
  return c.json(installations, 200, NO_STORE)
}
