import type { AppConfig } from './config'
import type { GithubOidcClaims } from './oidc'
import type { TokenGrant } from './github-app'
import { matchesWorkflowRef } from './workflow-ref'

export type AuthorizeResult = { ok: true; grant: TokenGrant } | { ok: false; reason: string }

/**
 * The calling job's `job_workflow_ref` must match a configured rule; that rule
 * supplies the exact repositories and permissions requested from GitHub.
 */
export function authorize(app: AppConfig, claims: GithubOidcClaims): AuthorizeResult {
  if (typeof claims.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(claims.repository)) {
    return { ok: false, reason: 'Token is missing a valid repository claim' }
  }

  const ref = claims.job_workflow_ref
  if (typeof ref !== 'string') {
    return { ok: false, reason: 'Token is missing the job_workflow_ref claim' }
  }

  const rule =
    app.workflows.find((r) => r.jobWorkflowRef === ref) ??
    app.workflows.find((r) => matchesWorkflowRef(ref, r.jobWorkflowRef))
  if (!rule) {
    return { ok: false, reason: 'Workflow is not allowed to use this GitHub App' }
  }
  return { ok: true, grant: { repositories: rule.repositories, permissions: rule.permissions } }
}
