import { exportStoredRules } from '@/lib/migrate'
import { NO_STORE, proxyEnv, withErrorHandling } from '../../oidc'
import { refuseUnlessRulesRepo, requestedOwners } from '../authorize'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** GET /api/rules-repo/export: rules files for the owners' apps whose rules are still in the database. Changes no rule. */
export const GET = withErrorHandling(async (req: Request) => {
  const refused = await refuseUnlessRulesRepo(req)
  if (refused) return refused
  return Response.json(await exportStoredRules(requestedOwners(req), proxyEnv()), { headers: NO_STORE })
})
