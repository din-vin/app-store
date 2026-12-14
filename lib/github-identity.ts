import { cache } from 'react'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { and, eq } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { account, githubApps } from '@/lib/db/schema'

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

export const getSession = cache(async () => auth.api.getSession({ headers: await headers() }))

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

  let accessToken: string | undefined
  try {
    const [githubAccount] = await db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, session.user.id), eq(account.providerId, 'github')))
      .limit(1)
    if (githubAccount) {
      const result = await auth.api.getAccessToken({ body: { accountId: githubAccount.id }, headers: await headers() })
      accessToken = result?.accessToken
    }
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
    userId: session.user.id,
    login: me.login,
    avatarUrl: me.avatar_url,
    adminOrgs: memberships.filter((m) => m.role === 'admin' && m.state === 'active').map((m) => m.organization.login),
  }
})

export function canManageOwner(identity: GithubIdentity, ownerLogin: string): boolean {
  const owner = ownerLogin.toLowerCase()
  return identity.login.toLowerCase() === owner || identity.adminOrgs.some((org) => org.toLowerCase() === owner)
}

export async function listManagedApps(identity: GithubIdentity) {
  const apps = await db.select().from(githubApps).orderBy(githubApps.createdAt)
  return apps.filter((app) => canManageOwner(identity, app.ownerLogin))
}

/** 404s unless the signed-in user administers the app's owner account. */
export async function requireManagedApp(appId: string) {
  if (!/^\d+$/.test(appId)) notFound()
  const identity = await getGithubIdentity()
  const [app] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  if (!app || !canManageOwner(identity, app.ownerLogin)) notFound()
  return { identity, app }
}
