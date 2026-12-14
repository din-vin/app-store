import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { githubApps } from '@/lib/db/schema'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { createAppJwt } from '@/lib/gh-proxy/github-app'

type AppRow = typeof githubApps.$inferSelect

const SYNC_INTERVAL_MS = 5 * 60 * 1000
const lastChecked = new Map<string, number>()

/**
 * GitHub Apps can be transferred between accounts, so GitHub is the source of truth
 * for the owner. Updates the stored owner when it changed; returns the current row.
 */
export async function syncAppOwner(app: AppRow): Promise<AppRow> {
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
    const { owner } = (await res.json()) as { owner?: { login: string; type: string } }
    lastChecked.set(app.appId, Date.now())
    if (!owner || (owner.login === app.ownerLogin && owner.type === app.ownerType)) return app

    const [updated] = await db
      .update(githubApps)
      .set({ ownerLogin: owner.login, ownerType: owner.type })
      .where(eq(githubApps.appId, app.appId))
      .returning()
    return updated ?? app
  } catch (error) {
    console.error('[apps] unable to sync owner for app', app.appId, error)
    return app
  }
}
