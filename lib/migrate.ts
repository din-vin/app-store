import { and, eq, isNull } from 'drizzle-orm'
import { storedAppKey } from '@/lib/app-key'
import { syncAppOwner } from '@/lib/app-owner-sync'
import { db, ensureSchema } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { githubGet } from '@/lib/github-api'
import {
  ConfigError,
  createAppJwt,
  repoRules,
  toWorkflowRule,
  type ProxyEnv,
  type WorkflowRule,
} from '@/lib/github-app'
import { parseRulesFile, rulesFilePath, toRulesFile } from '@/lib/rules-repo'
import { log } from '@/lib/telemetry'
import { importGitHubAppKey, kmsKeyName } from '@/lib/vercel-kms'

type StoredApp = typeof githubApps.$inferSelect

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Moves an app's key from the database into Vercel KMS. The stored copy goes only once GitHub accepts the KMS key. */
export async function moveAppKeyToKms(app: StoredApp): Promise<{ moved: boolean; error?: string }> {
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
    const accepted = await githubGet<{ id: number }>('/app', await createAppJwt(appId, { kmsIssuerId }))
    if (String(accepted.id) !== appId) throw new Error(`GitHub answered for app ${accepted.id}`)
  } catch (error) {
    log('error', 'kms key check failed', { appId, error: message(error) })
    return {
      moved: false,
      error: `The key could not sign from Vercel KMS, so nothing changed. Delete ${kmsKeyName(appId)} there and try again.`,
    }
  }

  await db
    .update(githubApps)
    .set({ kmsIssuerId, privateKeyEnc: '' })
    .where(and(eq(githubApps.appId, appId), isNull(githubApps.kmsIssuerId)))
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

export type KeyResult = { app_id: string; name: string; status: 'moved' | 'already_in_kms' | 'failed'; reason?: string }

/** Moves the stored keys of these accounts' apps into Vercel KMS, one app at a time. An app that fails keeps its stored key. */
export async function moveKeysToKms(owners: string[]): Promise<KeyResult[]> {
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

export type RulesResult = {
  app_id: string
  name: string
  status: 'exported' | 'already_in_repo' | 'no_rules' | 'failed'
  /** Where the app's private key is. */
  key: 'kms' | 'database'
  /** Where the file goes and what it holds, when `status` is `exported`. */
  path?: string
  content?: string
  /** Rules left out because they grant nothing today and a file may not hold them. */
  skipped?: { workflow: string; reason: string }[]
  reason?: string
}

/** A rules file for each of these accounts' apps whose rules are still in the database. */
export async function exportStoredRules(owners: string[], env: ProxyEnv): Promise<RulesResult[]> {
  const results: RulesResult[] = []
  for (const stored of await appsOf(owners)) {
    const result = {
      app_id: stored.appId,
      name: stored.name,
      key: stored.kmsIssuerId ? ('kms' as const) : ('database' as const),
    }
    try {
      if (await hasFile(stored, env)) {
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
        try {
          parseRulesFile(toRulesFile(app, [rule]), app.appId, app.ownerLogin)
          kept.push(rule)
        } catch (error) {
          skipped.push({ workflow: rule.jobWorkflowRef, reason: message(error) })
        }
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

async function hasFile(app: StoredApp, env: ProxyEnv): Promise<boolean> {
  try {
    return (await repoRules(app, env)) !== undefined
  } catch (error) {
    // The file is there but wrong, or the repository is unreadable. Either way there is nothing to add.
    if (error instanceof ConfigError) return true
    throw error
  }
}
