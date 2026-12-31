import { eq } from 'drizzle-orm'
import { db, ensureSchema } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { storedAppKey } from '@/lib/app-key'
import { createAppJwt, type Permissions } from '@/lib/github-app'
import { LEVEL_RANK } from '@/lib/presets'

type AppRow = typeof githubApps.$inferSelect

/**
 * Page loads and token requests all refresh an app from GitHub. Reusing a recent result (and sharing an
 * in-flight one) keeps one signed-in user or caller from fanning out into repeated GitHub /app calls
 * that burn each app's rate limit. A refresh stays shared until it settles, so refreshes never overlap;
 * the reuse window then starts, and is short after a failure so recovery is quick.
 *
 * A reused result is bound to the owner in the database row it was computed from. When another instance
 * has since recorded a transfer, the stored owner differs and the app is refreshed from GitHub instead,
 * so a stale owner is never reused after transfer cleanup.
 */
const SYNC_TTL_MS = 30_000
const FAILED_SYNC_TTL_MS = 5_000
const recentSyncs = new Map<string, { row: Promise<AppRow>; owner: string; expiresAt: number }>()

const ownerKey = (app: Pick<AppRow, 'ownerLogin' | 'ownerType'>) => `${app.ownerType}:${app.ownerLogin}`

/**
 * GitHub Apps can be transferred between accounts, so GitHub is the source of truth
 * for the owner. Updates the stored owner when it changed; returns the current row.
 */
export function syncAppOwner(app: AppRow): Promise<AppRow> {
  const hit = recentSyncs.get(app.appId)
  if (hit && hit.expiresAt > Date.now() && hit.owner === ownerKey(app)) {
    // The key may have moved to KMS since, so it always comes from the row just read.
    const { kmsIssuerId, privateKeyEnc } = app
    return hit.row.then((row) => ({ ...row, kmsIssuerId, privateKeyEnc }))
  }

  const row = syncAppOwnerNow(app)
  const entry = { row, owner: ownerKey(app), expiresAt: Number.POSITIVE_INFINITY }
  recentSyncs.set(app.appId, entry)
  row.then(
    (synced) => {
      entry.owner = ownerKey(synced)
      entry.expiresAt = Date.now() + SYNC_TTL_MS
    },
    () => {
      entry.expiresAt = Date.now() + FAILED_SYNC_TTL_MS
    },
  )
  return row
}

async function syncAppOwnerNow(app: AppRow): Promise<AppRow> {
  await ensureSchema()

  try {
    const jwt = await createAppJwt(app.appId, storedAppKey(app))
    const res = await fetch('https://api.github.com/app', {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'github-oidc-app-proxy',
        authorization: `Bearer ${jwt}`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`GitHub /app responded ${res.status}`)
    const body = (await res.json()) as {
      owner?: { login: string; type: string }
      permissions?: Permissions
    }
    const owner = body.owner
    if (!owner?.login || !owner.type) throw new Error('GitHub /app response is missing its owner')
    const permissions = body.permissions ?? app.permissions
    const synced = { ...app, permissions }
    if (owner.login === app.ownerLogin && owner.type === app.ownerType) {
      await grantNewAppPermissions(app, body.permissions)
      return synced
    }

    const updated = await db.transaction(async (tx) => {
      await tx.delete(workflowRules).where(eq(workflowRules.appId, app.appId))
      const [row] = await tx
        .update(githubApps)
        .set({ ownerLogin: owner.login, ownerType: owner.type, permissions })
        .where(eq(githubApps.appId, app.appId))
        .returning()
      return row
    })
    return updated ? { ...updated, permissions } : synced
  } catch (error) {
    console.error('[apps] unable to sync owner for app', app.appId, error)
    throw error
  }
}

function samePermissions(left: Permissions, right: Permissions): boolean {
  const names = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const name of names) if (left[name] !== right[name]) return false
  return true
}

/** An unrestricted rule that covered the app's previous permissions may inherit newly added permissions. */
function coversApp(rule: Permissions, appPermissions: Permissions): boolean {
  return Object.entries(appPermissions).every(([name, level]) => {
    const granted = rule[name]
    return granted !== undefined && LEVEL_RANK[granted] >= LEVEL_RANK[level]
  })
}

async function grantNewAppPermissions(app: AppRow, live: Permissions | undefined): Promise<void> {
  if (!live || samePermissions(live, app.permissions)) return
  const previous = app.permissions
  await db.update(githubApps).set({ permissions: live }).where(eq(githubApps.appId, app.appId))
  const rules = await db.select().from(workflowRules).where(eq(workflowRules.appId, app.appId))
  for (const rule of rules) {
    if (!rule.allPermissions || !coversApp(rule.permissions, previous)) continue
    const next: Permissions = { ...rule.permissions }
    let changed = false
    for (const [name, level] of Object.entries(live)) {
      if (!next[name]) {
        next[name] = level
        changed = true
      }
    }
    if (!changed) continue
    await db
      .update(workflowRules)
      .set({ permissions: next, updatedAt: new Date() })
      .where(eq(workflowRules.id, rule.id))
  }
}

/** Refresh one app from GitHub before a token is issued, so a new app permission reaches full-read rules. */
export async function syncStoredApp(appId: string): Promise<void> {
  if (!/^\d+$/.test(appId)) return
  await ensureSchema()
  const [app] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  if (app) await syncAppOwner(app)
}
