import { moveKeysToKms } from '@/lib/migrate'
import { NO_STORE, withErrorHandling } from '../../oidc'
import { refuseUnlessRulesRepo, requestedOwners } from '../authorize'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** POST /api/rules-repo/move-keys: moves the keys of the owners' apps into Vercel KMS. No key is ever returned. */
export const POST = withErrorHandling(async (req: Request) => {
  const refused = await refuseUnlessRulesRepo(req)
  if (refused) return refused
  return Response.json(await moveKeysToKms(requestedOwners(req)), { headers: NO_STORE })
})
