import { GithubApiError, listInstallations, listedInstallation } from '@/lib/github-app'
import { setSpanAttributes, withSpan } from '@/lib/telemetry'
import { NO_STORE, NUMERIC_ID, authorizeCaller, bearerToken, oauthError, proxyEnv, withErrorHandling } from '../../../oidc'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/apps/:app_id/installations — flat `{ app_id, installation_id }` rows
 * for that app, when the workflow is allowed to use it. The same set can be
 * passed as `installation_id` to the token exchange. An env pin narrows the rows.
 * The workflow rule's `installations` selects the calling account, every
 * installation, or account-login globs.
 */
export const GET = withErrorHandling(
  async (req: Request, { params }: { params: Promise<{ app_id: string }> }) => {
    const env = proxyEnv()
    const { app_id: appId } = await params
    if (!NUMERIC_ID.test(appId)) {
      return oauthError(400, 'invalid_request', 'app_id must be the numeric GitHub App ID')
    }
    setSpanAttributes({ 'gh_proxy.app_id': appId, 'gh_proxy.method': 'list_installations' })

    const token = bearerToken(req)
    if (!token) return oauthError(401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')

    const caller = await authorizeCaller(req, env, appId, token, 401)
    if (!caller.ok) return caller.response

    try {
      const installations = await withSpan('gh_proxy.list_installations', { 'gh_proxy.app_id': appId }, () =>
        listInstallations(caller.config, caller.privateKey, caller.claims.repository ?? '', caller.grant.installations),
      )
      setSpanAttributes({ 'gh_proxy.decision': 'allow' })
      return Response.json(
        installations.map((installation) => listedInstallation(appId, installation)),
        { headers: NO_STORE },
      )
    } catch (err) {
      if (err instanceof GithubApiError) return oauthError(502, 'server_error', err.message)
      throw err
    }
  },
)
