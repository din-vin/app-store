import { eq } from 'drizzle-orm'
import { db, ensureInstallationsColumn } from '@/lib/db'
import { githubApps, workflowRules } from '@/lib/db/schema'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { createAppJwt, type Permissions } from '@/lib/github-app'
import { LEVEL_RANK } from '@/lib/presets'

type AppRow = typeof githubApps.$inferSelect

const SYNC_INTERVAL_MS = 5 * 60 * 1000
const lastChecked = new Map<string, number>()

/**
 * GitHub Apps can be transferred between accounts, so GitHub is the source of truth
 * for the owner. Updates the stored owner when it changed; returns the current row.
 */
export async function syncAppOwner(app: AppRow): Promise<AppRow> {
  await ensureInstallationsColumn()
  const checkedAt = lastChecked.get(app.appId)
  if (checkedAt && Date.now() - checkedAt < SYNC_INTERVAL_MS) return app

  try {
    const privateKey = decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key'))
    const jwt = await createAppJwt(app.appId, privateKey)
    const res = await fetch('https://api.github.com/app', {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'github-oidc-app-proxy',
        authorization: `Bearer ${jwt}`,
      },
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`GitHub /app responded ${res.status}`)
    const body = (await res.json()) as {
      owner?: { login: string; type: string }
      permissions?: Permissions
    }
    lastChecked.set(app.appId, Date.now())
    const permissions = body.permissions ?? app.permissions
    await grantNewAppPermissions(app, body.permissions)
    const synced = { ...app, permissions }
    const owner = body.owner
    if (!owner || (owner.login === app.ownerLogin && owner.type === app.ownerType)) return synced

    const [updated] = await db
      .update(githubApps)
      .set({ ownerLogin: owner.login, ownerType: owner.type })
      .where(eq(githubApps.appId, app.appId))
      .returning()
    return updated ? { ...updated, permissions } : synced
  } catch (error) {
    console.error('[apps] unable to sync owner for app', app.appId, error)
    return app
  }
}

function samePermissions(left: Permissions, right: Permissions): boolean {
  const names = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const name of names) if (left[name] !== right[name]) return false
  return true
}

/** A rule that already granted every permission the app had should gain permissions added on GitHub later. */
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
    if (!coversApp(rule.permissions, previous)) continue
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
  const [app] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  if (app) await syncAppOwner(app)
}
