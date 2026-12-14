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
  /** Organizations where GitHub currently reports this user as an active admin. */
  adminOrgs: string[]
  /**
   * False when this sign-in's GitHub token cannot see private organization membership.
   * `adminOrgs` may then omit organizations the user still administers.
   */
  orgAdminVerified: boolean
}

type OrgMembership = { role?: string; state?: string; organization?: { login?: string } }

const MAX_ORG_PAGES = 10
const ORG_READ_SCOPES = new Set(['read:org', 'write:org', 'admin:org'])

/** Classic OAuth tokens list their scopes. GitHub App user tokens omit the header and already return every membership. */
function scopesHidePrivateOrgs(header: string | null): boolean {
  if (!header) return false
  const scopes = header
    .split(',')
    .map((scope) => scope.trim().toLowerCase())
    .filter(Boolean)
  if (scopes.length === 0) return false
  return !scopes.some((scope) => ORG_READ_SCOPES.has(scope))
}

function nextPagePath(link: string | null): string | undefined {
  if (!link) return
  for (const part of link.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/)
    if (!match?.[1]) continue
    try {
      const url = new URL(match[1])
      if (url.origin !== 'https://api.github.com') return
      return `${url.pathname}${url.search}`
    } catch {
      return
    }
  }
}

/**
 * Active org-admin logins for this token. A failed or incomplete read returns
 * `verified: false` and never falls back to who created an app.
 */
async function loadAdminOrgs(token: string): Promise<{ adminOrgs: string[]; verified: boolean }> {
  const adminOrgs: string[] = []
  let path: string | undefined = '/user/memberships/orgs?state=active&per_page=100'
  let verified = true
  try {
    for (let page = 0; page < MAX_ORG_PAGES && path; page++) {
      const res = await fetch(`https://api.github.com${path}`, {
        headers: { ...GITHUB_HEADERS, authorization: `Bearer ${token}` },
        cache: 'no-store',
      })
      if (page === 0 && scopesHidePrivateOrgs(res.headers.get('x-oauth-scopes'))) verified = false
      const body: unknown = res.ok ? await res.json() : null
      if (!res.ok || !Array.isArray(body)) return { adminOrgs, verified: false }
      for (const membership of body as OrgMembership[]) {
        const login = membership.organization?.login
        if (membership.role === 'admin' && membership.state === 'active' && login) adminOrgs.push(login)
      }
      const next = nextPagePath(res.headers.get('link'))
      if (!next) return { adminOrgs, verified }
      path = next
    }
    return { adminOrgs, verified: false }
  } catch (error) {
    console.error('[setup] unable to list organization memberships', error)
    return { adminOrgs: [], verified: false }
  }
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

  const [me, orgs] = await Promise.all([
    githubGet<{ login: string; avatar_url: string }>('/user', accessToken),
    loadAdminOrgs(accessToken),
  ])

  return {
    userId,
    login: me.login,
    avatarUrl: me.avatar_url,
    adminOrgs: orgs.adminOrgs,
    orgAdminVerified: orgs.verified,
  }
})

export function canManageOwner(identity: GithubIdentity, ownerLogin: string): boolean {
  const owner = ownerLogin.toLowerCase()
  return identity.login.toLowerCase() === owner || identity.adminOrgs.some((org) => org.toLowerCase() === owner)
}

/**
 * Current GitHub authority only. Creating the app does not keep access after
 * the creator no longer owns it or is no longer an admin of the owning organization.
 */
export function canManageApp(identity: GithubIdentity, app: { ownerLogin: string; ownerType: string }) {
  const owner = app.ownerLogin.toLowerCase()
  if (app.ownerType === 'User') return identity.login.toLowerCase() === owner
  if (app.ownerType === 'Organization') return identity.adminOrgs.some((org) => org.toLowerCase() === owner)
  return false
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
