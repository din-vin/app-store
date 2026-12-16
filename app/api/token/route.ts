import { GithubApiError, getInstallationAccessToken, type Permissions } from '@/lib/github-app'
import { setSpanAttributes, withSpan } from '@/lib/telemetry'
import {
  NO_STORE,
  NUMERIC_ID,
  appAudience,
  authorizeCaller,
  normalizeAudience,
  oauthError,
  proxyEnv,
  withErrorHandling,
} from '../oidc'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** RFC 8693 OAuth 2.0 Token Exchange identifiers. */
const GRANT_TYPE_TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
const TOKEN_TYPE_ID_TOKEN = 'urn:ietf:params:oauth:token-type:id_token'
const TOKEN_TYPE_JWT = 'urn:ietf:params:oauth:token-type:jwt'
const TOKEN_TYPE_ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token'

const SUBJECT_TOKEN_TYPES = new Set([TOKEN_TYPE_ID_TOKEN, TOKEN_TYPE_JWT])

async function readParams(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? ''
  const raw: Record<string, unknown> = type.includes('application/json')
    ? await req.json().catch(() => ({}))
    : Object.fromEntries(await req.formData().catch(() => new FormData()))
  const params: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return params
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

/**
 * POST /api/token — RFC 8693 token exchange. Exchanges a GitHub Actions OIDC
 * token (`subject_token`) for a GitHub App installation access token.
 *
 * - `app_id` (required): the GitHub App ID.
 * - `permissions` (optional): `all` issues every permission the installation has.
 *   Otherwise the workflow rule's permission list is used.
 * - `installation_id` (optional): the installation to issue for. It must match the
 *   workflow rule's `installations` (`own`, `*`, or account globs) and any app pin.
 *   Defaults to the app's configured installation, else the installation on the
 *   calling repository.
 * - `audience` (optional): if sent, must equal the OIDC token's expected `aud`.
 */
export const POST = withErrorHandling(async (req: Request) => {
  const env = proxyEnv()
  const params = await readParams(req)

  if (params.grant_type !== GRANT_TYPE_TOKEN_EXCHANGE) {
    return oauthError(400, 'unsupported_grant_type', `grant_type must be ${GRANT_TYPE_TOKEN_EXCHANGE}`)
  }
  if (!params.subject_token) {
    return oauthError(400, 'invalid_request', 'subject_token is required')
  }
  if (!SUBJECT_TOKEN_TYPES.has(params.subject_token_type ?? '')) {
    return oauthError(400, 'invalid_request', `subject_token_type must be ${TOKEN_TYPE_ID_TOKEN}`)
  }
  if (params.requested_token_type && params.requested_token_type !== TOKEN_TYPE_ACCESS_TOKEN) {
    return oauthError(400, 'invalid_request', `requested_token_type must be ${TOKEN_TYPE_ACCESS_TOKEN}`)
  }
  const appId = params.app_id ?? ''
  if (!NUMERIC_ID.test(appId)) {
    return oauthError(400, 'invalid_request', 'app_id must be the numeric GitHub App ID')
  }
  const installationParam = params.installation_id ?? ''
  if (installationParam && !NUMERIC_ID.test(installationParam)) {
    return oauthError(400, 'invalid_request', 'installation_id must be a numeric installation ID')
  }
  const installationId = installationParam ? Number(installationParam) : undefined
  setSpanAttributes({
    'gh_proxy.app_id': appId,
    'gh_proxy.method': 'token_exchange',
    ...(installationId ? { 'gh_proxy.installation_id': installationId } : {}),
  })

  if (params.audience && normalizeAudience(params.audience) !== normalizeAudience(appAudience(req, env, appId))) {
    return oauthError(400, 'invalid_target', 'audience does not match this token service')
  }

  const caller = await authorizeCaller(req, env, appId, params.subject_token, 400)
  if (!caller.ok) return caller.response

  const askAll = params.permissions === 'all' || params.permissions === '*'
  if (askAll && caller.grant.permissions !== '*') {
    return oauthError(403, 'access_denied', 'permissions=all is not allowed: the matching workflow rule limits permissions')
  }
  const grant = caller.grant

  let issued: { token: string; expiresAt: number; permissions: Permissions }
  try {
    issued = await withSpan('gh_proxy.installation_token', { 'gh_proxy.app_id': appId }, () =>
      getInstallationAccessToken(caller.config, caller.privateKey, caller.claims.repository, grant, installationId),
    )
  } catch (err) {
    if (err instanceof GithubApiError) {
      return err.status === 403
        ? oauthError(400, 'invalid_target', err.message)
        : oauthError(502, 'server_error', err.message)
    }
    throw err
  }

  setSpanAttributes({ 'gh_proxy.decision': 'allow' })
  return Response.json(
    {
      access_token: issued.token,
      issued_token_type: TOKEN_TYPE_ACCESS_TOKEN,
      token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((issued.expiresAt - Date.now()) / 1000)),
      scope: toScope(issued.permissions),
    },
    { headers: NO_STORE },
  )
})
