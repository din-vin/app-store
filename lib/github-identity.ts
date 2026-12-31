import { cache } from 'react'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { eq } from 'drizzle-orm'
import {
  ConnectError,
  deleteTokenCacheEntry,
  getToken,
  NoValidTokenError,
  revokeToken,
  UserAuthorizationRequiredError,
  type ConnectTokenParams,
} from '@vercel/connect'
import { getAuth, GITHUB_CONNECTOR, isSignInConfigured } from '@/lib/auth'
import { db, ensureSchema } from '@/lib/db'
import { githubApps } from '@/lib/db/schema'
import { githubGet } from '@/lib/github-api'
import { syncAppOwner } from '@/lib/app-owner-sync'

const GITHUB_HEADERS = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'github-oidc-app-proxy',
}

export { githubGet }

export const getSession = cache(async () => {
  const requestHeaders = await headers()
  // The public pages show who is signed in, and must keep working where sign-in is not set up.
  if (!isSignInConfigured()) return null
  return getAuth().api.getSession({ headers: requestHeaders })
})

/** Same form as the IDs already stored in the database. */
export const userIdOf = (githubUserId: number | string) => `github|${githubUserId}`

/** `*` because a person's token is not tied to one account's installation. */
export const githubTokenParams = (subject: string) =>
  ({ subject: { type: 'user', id: subject }, installationId: '*' }) satisfies ConnectTokenParams

type GithubUser = { id: number; login: string; avatar_url: string }

/**
 * The signed-in person's GitHub token and account, or `undefined` when they have to approve access (again).
 *
 * `subject` is the GitHub user ID that sign-in returned. The approval link can be opened by someone else, whose
 * token is then stored for this subject, so a token of any other GitHub account is refused and revoked.
 */
export async function getGithubUser(subject: string): Promise<{ token: string; user: GithubUser } | undefined> {
  const params = githubTokenParams(subject)
  let token: string
  try {
    token = await getToken(GITHUB_CONNECTOR, params).catch((error) => {
      // The SDK remembers this answer for some seconds, and the person may have approved since.
      if (error instanceof UserAuthorizationRequiredError) return getToken(GITHUB_CONNECTOR, params, { forceRefresh: true })
      throw error
    })
  } catch (error) {
    if (!(error instanceof ConnectError)) throw error
    console.info('[auth] Vercel Connect gave no GitHub token', { code: error.code, status: error.status })
    if (error instanceof UserAuthorizationRequiredError || error instanceof NoValidTokenError) return undefined
    throw error
  }

  let user: GithubUser
  try {
    user = await githubGet<GithubUser>('/user', token)
  } catch (error) {
    if (!(error instanceof Error && /\b401\b/.test(error.message))) throw error
    deleteTokenCacheEntry(GITHUB_CONNECTOR, params)
    return undefined
  }
  if (String(user.id) !== subject) {
    console.error('[auth] refused a GitHub token of another account than the signed-in one')
    deleteTokenCacheEntry(GITHUB_CONNECTOR, params)
    await revokeToken(GITHUB_CONNECTOR, params).catch((error) => console.error('[auth] unable to revoke it', error))
    return undefined
  }
  return { token, user }
}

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

type OrgMembership = {
  role?: string
  state?: string
  organization_url?: string
  organization?: { login?: string }
}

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

function membershipOrgLogin(membership: OrgMembership): string | undefined {
  if (membership.organization?.login) return membership.organization.login
  if (!membership.organization_url) return
  try {
    const url = new URL(membership.organization_url)
    const [, kind, login] = url.pathname.split('/')
    if (url.origin === 'https://api.github.com' && kind === 'orgs' && login) return decodeURIComponent(login)
  } catch {
    return
  }
}

function isActiveAdmin(membership: { role?: string; state?: string }): boolean {
  return membership.role?.toLowerCase() === 'admin' && membership.state?.toLowerCase() === 'active'
}

/**
 * Active org-admin logins for this token. A failed or incomplete read returns
 * `verified: false` and never falls back to who created an app.
 * A GitHub App user token often omits organizations where that app is not installed,
 * so callers also check each organization that owns a stored app.
 */
async function loadAdminOrgs(token: string): Promise<{ adminOrgs: string[]; verified: boolean; status: number }> {
  const adminOrgs: string[] = []
  let path: string | undefined = '/user/memberships/orgs?state=active&per_page=100'
  let verified = true
  let status = 0
  try {
    for (let page = 0; page < MAX_ORG_PAGES && path; page++) {
      const res = await fetch(`https://api.github.com${path}`, {
        headers: { ...GITHUB_HEADERS, authorization: `Bearer ${token}` },
        cache: 'no-store',
      })
      if (page === 0) {
        status = res.status
        if (scopesHidePrivateOrgs(res.headers.get('x-oauth-scopes'))) verified = false
      }
      const body: unknown = res.ok ? await res.json() : null
      if (!res.ok || !Array.isArray(body)) return { adminOrgs, verified: false, status: res.status }
      for (const membership of body as OrgMembership[]) {
        const login = membershipOrgLogin(membership)
        if (isActiveAdmin(membership) && login) adminOrgs.push(login)
      }
      const next = nextPagePath(res.headers.get('link'))
      if (!next) return { adminOrgs, verified, status }
      path = next
    }
    return { adminOrgs, verified: false, status }
  } catch (error) {
    console.error('[setup] unable to list organization memberships', error)
    return { adminOrgs: [], verified: false, status }
  }
}

const ORG_LOGIN = /^[A-Za-z0-9-]+$/

/** Organizations that own a stored app. Checked individually because the membership list can omit them. */
async function storedOrganizationOwners(): Promise<string[]> {
  const rows = await db
    .select({ ownerLogin: githubApps.ownerLogin, ownerType: githubApps.ownerType })
    .from(githubApps)
  return [
    ...new Set(
      rows
        .filter((row) => row.ownerType === 'Organization' && ORG_LOGIN.test(row.ownerLogin))
        .map((row) => row.ownerLogin),
    ),
  ]
}

/** True when GitHub says this user is an active admin of one organization. `null` when the token cannot answer. */
async function activeAdminOf(token: string, org: string): Promise<boolean | null> {
  const res = await fetch(`https://api.github.com/user/memberships/orgs/${encodeURIComponent(org)}`, {
    headers: { ...GITHUB_HEADERS, authorization: `Bearer ${token}` },
    cache: 'no-store',
  })
  if (res.status === 404) return false
  if (!res.ok) return null
  const body = (await res.json()) as { role?: string; state?: string }
  return isActiveAdmin(body)
}

/** `viewerCanAdminister` is true only for someone who can administer the organization right now. */
async function administeredViaGraphql(token: string, orgs: string[]): Promise<string[]> {
  if (orgs.length === 0) return []
  const fields = orgs
    .map((org, index) => `o${index}: organization(login: ${JSON.stringify(org)}) { viewerCanAdminister }`)
    .join('\n')
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { ...GITHUB_HEADERS, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ query: `query { ${fields} }` }),
  })
  if (!res.ok) return []
  const body = (await res.json()) as { data?: Record<string, { viewerCanAdminister?: boolean } | null> }
  return orgs.filter((org, index) => body.data?.[`o${index}`]?.viewerCanAdminister === true)
}

async function confirmStoredOrgAdmins(token: string, already: Set<string>): Promise<string[]> {
  const owners = (await storedOrganizationOwners()).filter((org) => !already.has(org.toLowerCase()))
  const confirmed: string[] = []
  const unresolved: string[] = []
  await Promise.all(
    owners.map(async (org) => {
      const admin = await activeAdminOf(token, org)
      if (admin === true) confirmed.push(org)
      else if (admin === null) unresolved.push(org)
    }),
  )
  confirmed.push(...(await administeredViaGraphql(token, unresolved)))
  return confirmed
}

/** Signed-in user's GitHub login and admin orgs, verified live against GitHub. */
export const getGithubIdentity = cache(async (): Promise<GithubIdentity> => {
  const session = await getSession()
  if (!session) redirect('/sign-in')

  let github: Awaited<ReturnType<typeof getGithubUser>>
  try {
    github = await getGithubUser(session.user.connectSubject)
  } catch (error) {
    console.error('[setup] unable to load GitHub access token', error)
  }
  if (!github) redirect('/sign-in?error=github')
  const { token: accessToken, user: me } = github
  const userId = userIdOf(me.id)
  const orgs = await loadAdminOrgs(accessToken)
  const known = new Set(orgs.adminOrgs.map((org) => org.toLowerCase()))
  const confirmed = await confirmStoredOrgAdmins(accessToken, known)
  console.info('[setup] organization admin lookup', {
    membershipStatus: orgs.status,
    listed: orgs.adminOrgs.length,
    confirmed: confirmed.length,
    verified: orgs.verified,
  })

  return {
    userId,
    login: me.login,
    avatarUrl: me.avatar_url,
    adminOrgs: [...orgs.adminOrgs, ...confirmed],
    orgAdminVerified: orgs.verified || confirmed.length > 0,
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
  await ensureSchema()
  const stored = await db.select().from(githubApps).orderBy(githubApps.createdAt)
  const results = await Promise.allSettled(stored.map(syncAppOwner))
  return results.flatMap((result) =>
    result.status === 'fulfilled' && canManageApp(identity, result.value) ? [result.value] : [],
  )
}

/** 404s unless the signed-in user administers the app's owner account. */
export async function requireManagedApp(appId: string) {
  if (!/^\d+$/.test(appId)) notFound()
  const identity = await getGithubIdentity()
  await ensureSchema()
  const [stored] = await db.select().from(githubApps).where(eq(githubApps.appId, appId))
  const app = stored && (await syncAppOwner(stored))
  if (!app || !canManageApp(identity, app)) notFound()
  return { identity, app }
}
