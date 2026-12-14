import { listInstallations, listedInstallation, loadAllApps } from '@/lib/github-app'
import { log, setSpanAttributes, withSpan } from '@/lib/telemetry'
import {
  NO_STORE,
  appAudience,
  authorizeWorkflow,
  bearerToken,
  normalizeAudience,
  oauthError,
  proxyEnv,
  serviceAudience,
  verifyGithubOidcToken,
  withErrorHandling,
} from '../oidc'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/installations — a flat list of the installations a token can be issued
 * for. Each row is `app_id` and `installation_id`. Authenticated with the workflow's
 * OIDC token (`aud` = this service) as a Bearer token. Apps whose rules deny the
 * workflow, or that require a different audience, are omitted. An env pin
 * (`installationId` / `installationOwner`) narrows one app's rows. The workflow
 * rule's `installations` does the rest: `own` (the default) is the calling
 * account, `*` is every installation, and a list is account-login globs.
 */
export const GET = withErrorHandling(async (req: Request) => {
  const env = proxyEnv()
  setSpanAttributes({ 'gh_proxy.method': 'list_all_installations' })

  const token = bearerToken(req)
  if (!token) return oauthError(401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')

  const audience = serviceAudience(req, env)
  const claims = await verifyGithubOidcToken(token, env, audience)
  if (!claims) return oauthError(401, 'invalid_token', 'OIDC token is invalid, expired, or has the wrong audience')

  const authorized = (await loadAllApps(env)).flatMap((app) => {
    if (normalizeAudience(appAudience(req, env, app.config.appId)) !== normalizeAudience(audience)) return []
    const decision = authorizeWorkflow(app.config, claims)
    return decision.ok ? [{ ...app, grant: decision.grant }] : []
  })
  setSpanAttributes({ 'gh_proxy.authorized_app_count': authorized.length })

  const perApp = await Promise.all(
    authorized.map(async ({ config, loadPrivateKey, grant }) => {
      const appId = config.appId
      try {
        const installations = await withSpan('gh_proxy.list_installations', { 'gh_proxy.app_id': appId }, () =>
          listInstallations(config, loadPrivateKey(), claims.repository ?? '', grant.installations),
        )
        return installations.map((installation) => listedInstallation(appId, installation))
      } catch (err) {
        log('warn', 'listing installations failed', { appId, error: err instanceof Error ? err.message : String(err) })
        return []
      }
    }),
  )

  const installations = perApp.flat()
  setSpanAttributes({ 'gh_proxy.decision': 'allow', 'gh_proxy.installation_count': installations.length })
  return Response.json(installations, { headers: NO_STORE })
})
