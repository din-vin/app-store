import { cache } from 'react'
import { notFound, redirect } from 'next/navigation'
import { eq } from 'drizzle-orm'
import { auth0 } from '@/lib/auth0'
import { getGithubTokenForAuth0User } from '@/lib/auth0-management'
import { db } from '@/lib/db'
import { githubApps } from '@/lib/db/schema'
import { syncAppOwner } from '@/lib/app-owner-sync'

const GITHUB_HEADERS = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'github-oidc-app-proxy',
}

export async function githubGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { ...GITHUB_HEADERS, authorization: `Bearer ${token}` },
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`GitHub ${path} responded ${res.status}`)
  return res.json() as Promise<T>
}

export const getSession = cache(async () => auth0.getSession())

export type GithubIdentity = {
  userId: string
  login: string
  avatarUrl: string
  /** Organizations where the user is an active admin. */
  adminOrgs: string[]
}

/** Signed-in user's GitHub login and admin orgs, verified live against GitHub. */
export const getGithubIdentity = cache(async (): Promise<GithubIdentity> => {
  const session = await getSession()
  if (!session?.user) redirect('/sign-in')
  const userId = session.user.sub

  let accessToken: string | undefined
  try {
    accessToken = await getGithubTokenForAuth0User(userId)
  } catch (error) {
    console.error('[setup] unable to load GitHub access token', error)
  }
  if (!accessToken) redirect('/sign-in?error=github')

  const [me, memberships] = await Promise.all([
    githubGet<{ login: string; avatar_url: string }>('/user', accessToken),
    githubGet<{ role: string; state: string; organization: { login: string } }[]>(
      '/user/memberships/orgs?state=active&per_page=100',
      accessToken,
    ),
  ])

  return {
    userId,
    login: me.login,
    avatarUrl: me.avatar_url,
    adminOrgs: memberships.filter((m) => m.role === 'admin' && m.state === 'active').map((m) => m.organization.login),
  }
})

export function canManageOwner(identity: GithubIdentity, ownerLogin: string): boolean {
  const owner = ownerLogin.toLowerCase()
  return identity.login.toLowerCase() === owner || identity.adminOrgs.some((org) => org.toLowerCase() === owner)
}

/**
 * The creator keeps access after transferring the app to an org: sign-in uses a GitHub App
 * user token, which only reveals org admin membership when that app has Members: read on the org.
 */
export function canManageApp(identity: GithubIdentity, app: { ownerLogin: string; createdBy: string | null }) {
  return app.createdBy === identity.userId || canManageOwner(identity, app.ownerLogin)
}

export async function listManagedApps(identity: GithubIdentity) {
  const stored = await db.select().from(githubApps).orderBy(githubApps.createdAt)
  const apps = await Promise.all(stored.map(syncAppOwner))
  return apps.filter((app) => canManageApp(identity, app))
}

/** 404s unless the signed-in user administers the app's owner account. */
export async function requireManagedApp(appId: string) {
  if (!/^\d+$/.test(appId)) notFound()
  const identity = await getGithubIdentity()
  const [stored] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  const app = stored && (await syncAppOwner(stored))
  if (!app || !canManageApp(identity, app)) notFound()
  return { identity, app }
}
