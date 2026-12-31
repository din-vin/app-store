import { rulesReaderKey } from '@/lib/github-app'
import { rulesRepo, rulesRepoId } from '@/lib/rules-repo'
import { bearerToken, oauthError, proxyEnv, serviceAudience, verifyGithubOidcToken } from '../oidc'

/** The `owners` query parameter: whose apps to work on, separated by commas or spaces. */
export function requestedOwners(req: Request): string[] {
  return (new URL(req.url).searchParams.get('owners') ?? '').split(/[\s,]+/).filter(Boolean)
}

/**
 * Admits only workflows that live on the rules repository's own branch and were started there by hand. Whoever can push to that
 * branch already decides what every app may do, so this gives them nothing new. Returns the refusal, if any.
 */
export async function refuseUnlessRulesRepo(req: Request): Promise<Response | undefined> {
  const env = proxyEnv()
  const token = bearerToken(req)
  if (!token) return oauthError(401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')
  const claims = await verifyGithubOidcToken(token, env, serviceAudience(req, env))
  if (!claims) return oauthError(401, 'invalid_token', 'OIDC token is invalid, expired, or has the wrong audience')

  const denied = () => oauthError(403, 'access_denied', 'Only a workflow in the rules repository may do this')
  const repo = rulesRepo(env)
  if (!repo) return denied()
  const { repository, repository_id: repositoryId, job_workflow_ref: ref } = claims
  if (typeof repository !== 'string' || repository.toLowerCase() !== repo.repository.toLowerCase()) return denied()
  if (typeof ref !== 'string' || claims.event_name !== 'workflow_dispatch') return denied()
  if (!ref.startsWith(`${repository}/.github/workflows/`) || !ref.endsWith(`@refs/heads/${repo.ref}`)) return denied()
  if (repositoryId !== (await rulesRepoId(repo, () => rulesReaderKey(repo)))) return denied()
  if (requestedOwners(req).length === 0) return oauthError(400, 'invalid_request', 'owners is required')
  return undefined
}
