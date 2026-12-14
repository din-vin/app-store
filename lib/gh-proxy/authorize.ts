import type { AppConfig } from './config'
import type { GithubOidcClaims } from './oidc'
import type { TokenGrant } from './github-app'
import { isSubjectAllowed, matchesWorkflowRef } from './subject'

export type AuthorizeResult = { ok: true; grant: TokenGrant } | { ok: false; reason: string }

/**
 * Both checks must pass when configured:
 * - `allowedSubjects` gates on the `sub` claim.
 * - `workflows` gates on `job_workflow_ref`; the first matching rule supplies
 *   the exact permissions requested from GitHub for the installation token.
 */
export function authorize(app: AppConfig, claims: GithubOidcClaims): AuthorizeResult {
  if (typeof claims.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(claims.repository)) {
    return { ok: false, reason: 'Token is missing a valid repository claim' }
  }

  if (app.allowedSubjects) {
    if (typeof claims.sub !== 'string' || !isSubjectAllowed(claims.sub, app.allowedSubjects)) {
      return { ok: false, reason: 'Subject is not allowed to use this GitHub App' }
    }
  }

  if (!app.workflows) {
    return { ok: true, grant: { permissions: app.permissions, scopeToCallerRepository: app.scopeToCallerRepository } }
  }

  const ref = claims.job_workflow_ref
  const rule = typeof ref === 'string' ? app.workflows.find((r) => matchesWorkflowRef(ref, r.jobWorkflowRef)) : undefined
  if (!rule) {
    return { ok: false, reason: 'Workflow is not allowed to use this GitHub App' }
  }
  return {
    ok: true,
    grant: {
      permissions: rule.permissions,
      scopeToCallerRepository: rule.scopeToCallerRepository ?? app.scopeToCallerRepository,
    },
  }
}
