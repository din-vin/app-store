import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { getPrivateKey, loadApps, type AppConfig, type ProxyEnv, type WorkflowRule } from './config'

export type ResolvedApp = { config: AppConfig; privateKey: string }

export function toWorkflowRule(row: typeof workflowRules.$inferSelect): WorkflowRule {
  return {
    jobWorkflowRef: row.jobWorkflowRef,
    repositories: row.repositories.includes('*') ? '*' : row.repositories,
    permissions: row.permissions,
  }
}

/** IDs of every configured app: setup UI (database) apps plus GITHUB_APPS env apps. */
export async function listAppIds(envVars: ProxyEnv): Promise<string[]> {
  const rows = await db.select({ appId: githubApps.appId }).from(githubApps)
  const ids = new Set(rows.map((row) => row.appId))
  if (envVars.GITHUB_APPS) for (const id of loadApps(envVars).keys()) ids.add(id)
  return [...ids].sort((a, b) => Number(a) - Number(b))
}

/** Apps created in the setup UI (database) take precedence over the GITHUB_APPS env config. */
export async function resolveApp(appId: string, envVars: ProxyEnv): Promise<ResolvedApp | undefined> {
  if (!/^\d+$/.test(appId)) return undefined

  const [app] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  if (app) {
    const rules = await db.select().from(workflowRules).where(eq(workflowRules.appId, appId))
    return {
      config: { appId, installationOwner: app.ownerLogin, workflows: rules.map(toWorkflowRule) },
      privateKey: decryptSecret(app.privateKeyEnc, secretContext(appId, 'private_key')),
    }
  }

  if (envVars.GITHUB_APPS) {
    const config = loadApps(envVars).get(appId)
    if (config) return { config, privateKey: getPrivateKey(envVars, appId) }
  }
  return undefined
}
