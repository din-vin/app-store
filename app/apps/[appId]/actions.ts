'use server'

import { revalidatePath } from 'next/cache'
import { and, eq } from 'drizzle-orm'
import { db, ensureSchema } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { storedAppKey } from '@/lib/app-key'
import { githubGet } from '@/lib/github-api'
import { log } from '@/lib/telemetry'
import { importGitHubAppKey, kmsKeyName } from '@/lib/vercel-kms'
import { requireManagedApp } from '@/lib/github-identity'
import {
  ConfigError,
  WORKFLOW_REF_SHAPE,
  asCallers,
  asInstallations,
  asPermissions,
  asRepositoryIds,
  asRepositories,
  createAppJwt,
  repoRules,
  type CallerFilter,
  type InstallationFilter,
  type Permissions,
} from '@/lib/github-app'
import { LEVEL_RANK } from '@/lib/presets'

/** Rules kept in RULES_REPO are changed there. A database rule for such an app would have no effect. */
async function managedInRepo(app: { appId: string; ownerLogin: string }): Promise<boolean> {
  try {
    return (await repoRules(app, process.env)) !== undefined
  } catch (error) {
    if (error instanceof ConfigError) return true
    throw error
  }
}

export type RuleState = { error?: string; saved?: string }

export async function saveRule(appId: string, _prev: RuleState, formData: FormData): Promise<RuleState> {
  const { identity, app } = await requireManagedApp(appId)
  if (await managedInRepo(app)) return { error: 'Change this in the rules repository.' }

  const ref = String(formData.get('ref') ?? '').trim()
  if (ref.length > 300 || !WORKFLOW_REF_SHAPE.test(ref)) {
    return { error: 'Use the form owner/repo/.github/workflows/file.yml@refs/heads/main' }
  }

  const repositories =
    formData.get('scope') === 'all'
      ? ['*']
      : String(formData.get('repositories') ?? '')
          .split(/[\s,]+/)
          .filter(Boolean)
  let repositoryIds: string[]
  try {
    repositoryIds = asRepositoryIds(
      String(formData.get('repositoryIds') ?? '')
        .split(/[\s,]+/)
        .filter(Boolean),
      'Repository IDs',
    )
  } catch (error) {
    if (error instanceof ConfigError) return { error: error.message }
    throw error
  }

  // Only permissions the app itself holds can be granted, never above the app's level.
  const permissions: Permissions = {}
  for (const [name, appLevel] of Object.entries(app.permissions)) {
    const level = formData.get(`perm:${name}`)
    if (level !== 'read' && level !== 'write' && level !== 'admin') continue
    if (LEVEL_RANK[level] > LEVEL_RANK[appLevel]) return { error: `${name} cannot exceed ${appLevel}` }
    permissions[name] = level
  }

  const installationScope = String(formData.get('installations') ?? 'own')
  const installationValue =
    installationScope === 'all'
      ? '*'
      : installationScope === 'patterns'
        ? String(formData.get('installationPatterns') ?? '')
            .split(/[\s,]+/)
            .filter(Boolean)
        : 'own'

  const callerScope = String(formData.get('callers') ?? 'owner')
  const callerValue =
    callerScope === 'all'
      ? '*'
      : callerScope === 'patterns'
        ? String(formData.get('callerPatterns') ?? '')
            .split(/[\s,]+/)
            .filter(Boolean)
        : 'owner'

  let installations: InstallationFilter
  let callers: CallerFilter
  try {
    asRepositories(repositories, 'Repositories')
    asPermissions(permissions, 'Permissions')
    installations = asInstallations(installationValue, 'Installations')
    callers = asCallers(callerValue, 'Callers')
  } catch (error) {
    if (error instanceof ConfigError) return { error: error.message }
    throw error
  }

  const allPermissions = formData.get('all_permissions') === 'true'
  await ensureSchema()
  await db
    .insert(workflowRules)
    .values({
      appId,
      jobWorkflowRef: ref,
      repositoryIds,
      repositories,
      permissions,
      allPermissions,
      installations,
      callers,
      createdBy: identity.userId,
    })
    .onConflictDoUpdate({
      target: [workflowRules.appId, workflowRules.jobWorkflowRef],
      set: { repositoryIds, repositories, permissions, allPermissions, installations, callers, updatedAt: new Date() },
    })

  revalidatePath(`/apps/${appId}`)
  return { saved: ref }
}

export async function deleteRule(appId: string, formData: FormData) {
  const { app } = await requireManagedApp(appId)
  if (await managedInRepo(app)) return
  const id = Number(formData.get('id'))
  if (!Number.isSafeInteger(id)) return
  await db.delete(workflowRules).where(and(eq(workflowRules.appId, appId), eq(workflowRules.id, id)))
  revalidatePath(`/apps/${appId}`)
}

export type MoveKeyState = { error?: string }

/** Moves an app's key from the database into Vercel KMS. The stored copy goes only once GitHub accepts the KMS key. */
export async function moveKeyToKms(appId: string, _prev: MoveKeyState): Promise<MoveKeyState> {
  const { app } = await requireManagedApp(appId)
  const key = storedAppKey(app)
  if (!('pem' in key)) return {}

  let kmsIssuerId: string
  try {
    kmsIssuerId = await importGitHubAppKey(appId, key.pem)
  } catch (error) {
    log('error', 'kms import failed', { appId, error: error instanceof Error ? error.message : String(error) })
    return {
      error: `Vercel KMS did not take the key, so nothing changed. If ${kmsKeyName(appId)} already exists there, delete it first.`,
    }
  }
  try {
    const accepted = await githubGet<{ id: number }>('/app', await createAppJwt(appId, { kmsIssuerId }))
    if (String(accepted.id) !== appId) throw new Error(`GitHub answered for app ${accepted.id}`)
  } catch (error) {
    log('error', 'kms key check failed', { appId, error: error instanceof Error ? error.message : String(error) })
    return {
      error: `The key could not sign from Vercel KMS, so nothing changed. Delete ${kmsKeyName(appId)} there and try again.`,
    }
  }

  await db.update(githubApps).set({ kmsIssuerId, privateKeyEnc: '' }).where(eq(githubApps.appId, appId))
  log('info', 'app key moved to kms', { appId })
  revalidatePath(`/apps/${appId}`)
  return {}
}
