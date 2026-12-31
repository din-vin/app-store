import { VercelKmsError } from '@vercel/kms'
import { and, eq, isNull } from 'drizzle-orm'
import { storedAppKey } from '@/lib/app-key'
import { syncAppOwner } from '@/lib/app-owner-sync'
import { db, ensureSchema } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { githubGet } from '@/lib/github-api'
import { createAppJwt, repoRules, rulesReaderKey, toWorkflowRule, type WorkflowRule } from '@/lib/github-app'
import { parseRulesFile, rulesFilePath, rulesReaderToken, rulesRepo, toRulesFile, type RulesRepo } from '@/lib/rules-repo'
import { log } from '@/lib/telemetry'
import { importGitHubAppKey, kmsKeyName } from '@/lib/vercel-kms'
import { matchesWorkflowRef } from '@/lib/workflow-ref'
import { NO_STORE, bearerToken, oauthError, proxyEnv, serviceAudience, verifyGithubOidcToken, withErrorHandling } from '../oidc'

/**
 * Moves what is still in the database out of it: rules into the rules repository, keys into Vercel KMS. Nothing else in the
 * service does this, so nothing moves until a workflow in the rules repository asks for it.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** GET /api/migrate: rules files for the owners' apps whose rules are still in the database. Changes no rule. */
export const GET = withErrorHandling(async (req: Request) => {
  const refused = await refuseUnlessRulesRepo(req)
  return refused ?? Response.json(await exportStoredRules(requestedOwners(req)), { headers: NO_STORE })
})

/** POST /api/migrate: moves the keys of the owners' apps into Vercel KMS. No key is ever returned. */
export const POST = withErrorHandling(async (req: Request) => {
  const refused = await refuseUnlessRulesRepo(req)
  return refused ?? Response.json(await moveKeysToKms(requestedOwners(req)), { headers: NO_STORE })
})

/** The `owners` query parameter: whose apps to work on, separated by commas or spaces. */
function requestedOwners(req: Request): string[] {
  return (new URL(req.url).searchParams.get('owners') ?? '').split(/[\s,]+/).filter(Boolean)
}

/**
 * Admits only workflows that live on the rules repository's own branch and were started there by hand. Whoever can push to that
 * branch already decides what every app may do, so this gives them nothing new. Returns the refusal, if any.
 */
async function refuseUnlessRulesRepo(req: Request): Promise<Response | undefined> {
  const env = proxyEnv()
  const token = bearerToken(req)
  if (!token) return oauthError(401, 'invalid_token', 'Authorization: Bearer <OIDC token> is required')
  const claims = await verifyGithubOidcToken(token, env, serviceAudience(req, env))
  if (!claims) return oauthError(401, 'invalid_token', 'OIDC token is invalid, expired, or has the wrong audience')

  const denied = () => oauthError(403, 'access_denied', 'Only a workflow in the rules repository may do this')
  const repo = rulesRepo(env)
  if (!repo) return denied()
  const { repository, repository_id: repositoryId, job_workflow_ref: workflowRef } = claims
  const branch = `refs/heads/${repo.ref}`
  if (typeof repository !== 'string' || repository.toLowerCase() !== repo.repository.toLowerCase()) return denied()
  if (claims.event_name !== 'workflow_dispatch' || claims.ref !== branch) return denied()
  // A branch name may contain "@", so the file name may not: everything after the first "@" is the ref.
  const prefix = `${repository}/.github/workflows/`
  if (typeof workflowRef !== 'string' || !workflowRef.startsWith(prefix)) return denied()
  const [, file, ref] = /^([^/@]+)@(.+)$/.exec(workflowRef.slice(prefix.length)) ?? []
  if (!file || ref !== branch) return denied()
  if (repositoryId !== (await rulesRepoId(repo))) return denied()
  if (requestedOwners(req).length === 0) return oauthError(400, 'invalid_request', 'owners is required')
  return undefined
}

/** GitHub's ID for the rules repository, which a repository that later takes over its name does not have. */
async function rulesRepoId(repo: RulesRepo): Promise<string> {
  const token = await rulesReaderToken(repo, () => rulesReaderKey(repo))
  return String((await githubGet<{ id: number }>(`/repos/${repo.repository}`, token)).id)
}

type StoredApp = typeof githubApps.$inferSelect

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const KMS_READY_TIMEOUT_MS = 15_000

/** An app JWT signed with a key that was just imported. For a moment after the import, KMS may not find it yet. */
async function firstKmsJwt(appId: string, kmsIssuerId: string): Promise<string> {
  const deadline = Date.now() + KMS_READY_TIMEOUT_MS
  for (;;) {
    try {
      return await createAppJwt(appId, { kmsIssuerId })
    } catch (error) {
      if (!(error instanceof VercelKmsError) || error.status !== 404 || Date.now() >= deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
}

/** Moves an app's key from the database into Vercel KMS. The stored copy goes only once GitHub accepts the KMS key. */
async function moveAppKeyToKms(app: StoredApp): Promise<{ moved: boolean; error?: string }> {
  const key = storedAppKey(app)
  if (!('pem' in key)) return { moved: false }
  const { appId } = app

  let kmsIssuerId: string
  try {
    kmsIssuerId = await importGitHubAppKey(appId, key.pem)
  } catch (error) {
    log('error', 'kms import failed', { appId, error: message(error) })
    return {
      moved: false,
      error: `Vercel KMS did not take the key, so nothing changed. If ${kmsKeyName(appId)} already exists there, delete it first.`,
    }
  }
  try {
    const accepted = await githubGet<{ id: number }>('/app', await firstKmsJwt(appId, kmsIssuerId))
    if (String(accepted.id) !== appId) throw new Error(`GitHub answered for app ${accepted.id}`)
  } catch (error) {
    log('error', 'kms key check failed', { appId, error: message(error) })
    return {
      moved: false,
      error: `The key could not sign from Vercel KMS, so nothing changed. Delete ${kmsKeyName(appId)} there and try again.`,
    }
  }

  const updated = await db
    .update(githubApps)
    .set({ kmsIssuerId, privateKeyEnc: '' })
    .where(and(eq(githubApps.appId, appId), isNull(githubApps.kmsIssuerId)))
    .returning({ appId: githubApps.appId })
  if (updated.length === 0) return { moved: false, error: 'The app changed while its key was being moved. Look at its page.' }
  log('info', 'app key moved to kms', { appId })
  return { moved: true }
}

/** The stored apps of these accounts, oldest first. Other people's apps are never touched. */
async function appsOf(owners: string[]): Promise<StoredApp[]> {
  await ensureSchema()
  const wanted = new Set(owners.map((owner) => owner.toLowerCase()))
  const apps = await db.select().from(githubApps).orderBy(githubApps.createdAt, githubApps.appId)
  return apps.filter((app) => wanted.has(app.ownerLogin.toLowerCase()))
}

/** The app as GitHub has it now. Fails when it is gone, or was transferred to an account not in `owners`. */
async function currentApp(app: StoredApp, owners: string[]): Promise<StoredApp> {
  const current = await syncAppOwner(app)
  if (!owners.some((owner) => owner.toLowerCase() === current.ownerLogin.toLowerCase())) {
    throw new Error(`The app now belongs to ${current.ownerLogin}`)
  }
  return current
}

type KeyResult = { app_id: string; name: string; status: 'moved' | 'already_in_kms' | 'failed'; reason?: string }

/** Moves the stored keys of these accounts' apps into Vercel KMS, one app at a time. An app that fails keeps its stored key. */
async function moveKeysToKms(owners: string[]): Promise<KeyResult[]> {
  const results: KeyResult[] = []
  for (const app of await appsOf(owners)) {
    const result = { app_id: app.appId, name: app.name }
    if (app.kmsIssuerId) {
      results.push({ ...result, status: 'already_in_kms' })
      continue
    }
    try {
      // Fails for an app that GitHub no longer has, before its key would be left behind in KMS.
      const { error } = await moveAppKeyToKms(await currentApp(app, owners))
      results.push(error ? { ...result, status: 'failed', reason: error } : { ...result, status: 'moved' })
    } catch (error) {
      results.push({ ...result, status: 'failed', reason: message(error) })
    }
  }
  return results
}

/** Whether a rule for `ref` can be the one that applies to a workflow which `other` matches too. */
function mayHide(ref: string, other: string): boolean {
  if (!other.includes('*')) return ref === other
  return ref.includes('*') || matchesWorkflowRef(ref, other)
}

type RulesResult = {
  app_id: string
  name: string
  status: 'exported' | 'already_in_repo' | 'no_rules' | 'failed'
  /** Where the app's private key is. */
  key: 'kms' | 'database'
  /** Where the file goes and what it holds, when `status` is `exported`. */
  path?: string
  content?: string
  /** Rules left out because they name no repository, so they grant nothing, and hide no rule that does. */
  skipped?: { workflow: string; reason: string }[]
  reason?: string
}

/** A rules file for each of these accounts' apps whose rules are still in the database. */
async function exportStoredRules(owners: string[]): Promise<RulesResult[]> {
  const results: RulesResult[] = []
  for (const stored of await appsOf(owners)) {
    const result = {
      app_id: stored.appId,
      name: stored.name,
      key: stored.kmsIssuerId ? ('kms' as const) : ('database' as const),
    }
    try {
      // An unreadable repository or a wrong file throws, and is reported as a failure.
      if ((await repoRules(stored, proxyEnv())) !== undefined) {
        results.push({ ...result, status: 'already_in_repo' })
        continue
      }
      // A transfer drops the app's database rules, so settle the owner before reading them.
      const app = await currentApp(stored, owners)
      const rows = await db
        .select()
        .from(workflowRules)
        .where(eq(workflowRules.appId, app.appId))
        .orderBy(workflowRules.id)
      const kept: WorkflowRule[] = []
      const skipped: { workflow: string; reason: string }[] = []
      for (const rule of rows.map(toWorkflowRule)) {
        if (rule.repositoryIds.length > 0) kept.push(rule)
        else skipped.push({ workflow: rule.jobWorkflowRef, reason: 'It lists no repository IDs, so it grants nothing' })
      }
      const hiding = skipped.filter((rule) => kept.some((other) => mayHide(rule.workflow, other.jobWorkflowRef)))
      if (hiding.length > 0) {
        const refs = hiding.map((rule) => rule.workflow).join(', ')
        throw new Error(
          `Without repository IDs these rules deny workflows that another rule would allow: ${refs}. Complete or delete them on the app's page first.`,
        )
      }
      const left = skipped.length > 0 ? { skipped } : {}
      if (kept.length === 0) {
        results.push({ ...result, status: 'no_rules', ...left })
        continue
      }
      const content = toRulesFile(app, kept)
      parseRulesFile(content, app.appId, app.ownerLogin)
      results.push({ ...result, status: 'exported', path: rulesFilePath(app.appId), content, ...left })
    } catch (error) {
      results.push({ ...result, status: 'failed', reason: message(error) })
    }
  }
  return results
}
