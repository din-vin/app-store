import { createPrivateKey } from 'node:crypto'
import { sign } from 'hono/utils/jwt/jwt'
import { HTTPException } from 'hono/http-exception'
import { GITHUB_API_ORIGIN, type AppConfig, type Permissions } from './config'

const GITHUB_HEADERS = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'github-oidc-app-proxy',
}

const pkcs8Cache = new Map<string, { source: string; pem: string }>()

/** GitHub issues PKCS#1 keys; WebCrypto (used by hono/jwt) needs PKCS#8. */
function toPkcs8(appId: string, pem: string): string {
  const hit = pkcs8Cache.get(appId)
  if (hit?.source === pem) return hit.pem
  const converted = createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem' }).toString()
  pkcs8Cache.set(appId, { source: pem, pem: converted })
  return converted
}

export async function createAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return sign({ iat: now - 60, exp: now + 9 * 60, iss: appId }, toPkcs8(appId, privateKeyPem), 'RS256')
}

async function githubJson<T>(path: string, appJwt: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${GITHUB_API_ORIGIN}${path}`, {
    ...init,
    headers: { ...GITHUB_HEADERS, authorization: `Bearer ${appJwt}`, ...(init.headers ?? {}) },
  })
  if (!res.ok) {
    console.error('[gh-proxy] GitHub App request failed', path, res.status, await res.text().catch(() => ''))
    throw new HTTPException(res.status === 404 ? 403 : 502, {
      message: res.status === 404 ? 'GitHub App is not installed for this target' : 'GitHub App authentication failed',
    })
  }
  return res.json() as Promise<T>
}

const installationIdCache = new Map<string, { id: number; expiresAt: number }>()

async function resolveInstallationId(app: AppConfig, appJwt: string, callerRepository: string): Promise<number> {
  if (app.installationId) return app.installationId

  const lookupPath = app.installationOwner
    ? `/users/${encodeURIComponent(app.installationOwner)}/installation`
    : `/repos/${callerRepository.split('/').map(encodeURIComponent).join('/')}/installation`
  const cacheKey = `${app.appId}:${lookupPath}`

  const hit = installationIdCache.get(cacheKey)
  if (hit && hit.expiresAt > Date.now()) return hit.id

  const { id } = await githubJson<{ id: number }>(lookupPath, appJwt)
  installationIdCache.set(cacheKey, { id, expiresAt: Date.now() + 10 * 60 * 1000 })
  return id
}

export type Installation = {
  id: number
  account: { login: string; type: string } | null
  repository_selection: string
  permissions: Permissions
}

type GithubInstallation = {
  id: number
  account?: { login: string; type: string } | null
  repository_selection: string
  permissions: Permissions
}

function toInstallation(raw: GithubInstallation): Installation {
  return {
    id: raw.id,
    account: raw.account ? { login: raw.account.login, type: raw.account.type } : null,
    repository_selection: raw.repository_selection,
    permissions: raw.permissions,
  }
}

/** Installations of the app the service is allowed to issue tokens for, honoring a pinned installation or owner. */
export async function listInstallations(app: AppConfig, privateKeyPem: string): Promise<Installation[]> {
  const appJwt = await createAppJwt(app.appId, privateKeyPem)
  const all: Installation[] = []
  for (let page = 1; page <= 10; page++) {
    const batch = await githubJson<GithubInstallation[]>(`/app/installations?per_page=100&page=${page}`, appJwt)
    all.push(...batch.map(toInstallation))
    if (batch.length < 100) break
  }
  return all.filter((installation) => isInstallationAllowed(app, installation))
}

function isInstallationAllowed(app: AppConfig, installation: Installation): boolean {
  if (app.installationId) return installation.id === app.installationId
  if (app.installationOwner) {
    return installation.account?.login.toLowerCase() === app.installationOwner.toLowerCase()
  }
  return true
}

const installationCache = new Map<string, { installation: Installation; expiresAt: number }>()

/**
 * Only GitHub's installation facts are cached; the allow check runs against the
 * current app config on every call, so owner/installation pin changes apply immediately.
 */
async function verifyInstallationId(app: AppConfig, appJwt: string, installationId: number): Promise<number> {
  const cacheKey = `${app.appId}:${installationId}`
  let installation = installationCache.get(cacheKey)
  if (!installation || installation.expiresAt <= Date.now()) {
    const fetched = toInstallation(await githubJson<GithubInstallation>(`/app/installations/${installationId}`, appJwt))
    installation = { installation: fetched, expiresAt: Date.now() + 10 * 60 * 1000 }
    installationCache.set(cacheKey, installation)
  }
  if (!isInstallationAllowed(app, installation.installation)) {
    throw new HTTPException(403, { message: 'Installation is not allowed for this app' })
  }
  return installation.installation.id
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

export type TokenGrant = {
  repositories: '*' | string[]
  permissions: Permissions
}

function permissionsKey(permissions: Permissions): string {
  return Object.keys(permissions)
    .sort()
    .map((name) => `${name}=${permissions[name]}`)
    .join(',')
}

/** Returns a (cached) installation access token for the app with the given grant. */
export async function getInstallationToken(
  app: AppConfig,
  privateKeyPem: string,
  callerRepository: string,
  grant: TokenGrant,
): Promise<string> {
  return (await getInstallationAccessToken(app, privateKeyPem, callerRepository, grant)).token
}

export async function getInstallationAccessToken(
  app: AppConfig,
  privateKeyPem: string,
  callerRepository: string,
  grant: TokenGrant,
  requestedInstallationId?: number,
): Promise<{ token: string; expiresAt: number }> {
  const repositories = grant.repositories === '*' ? undefined : [...grant.repositories].sort()
  const cacheKeyBase = [
    app.appId,
    requestedInstallationId ?? app.installationId ?? app.installationOwner ?? callerRepository,
    repositories?.join(',') ?? '*',
    permissionsKey(grant.permissions),
  ].join(':')

  const appJwt = await createAppJwt(app.appId, privateKeyPem)
  // Authorize the installation before any cache hit so a cached token never outlives a pin change.
  const installationId = requestedInstallationId
    ? await verifyInstallationId(app, appJwt, requestedInstallationId)
    : await resolveInstallationId(app, appJwt, callerRepository)

  const hit = tokenCache.get(cacheKeyBase)
  if (hit && hit.expiresAt - 60_000 > Date.now()) return hit

  const body: Record<string, unknown> = { permissions: grant.permissions }
  if (repositories) body.repositories = repositories

  const { token, expires_at } = await githubJson<{ token: string; expires_at: string }>(
    `/app/installations/${installationId}/access_tokens`,
    appJwt,
    { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
  )
  const entry = { token, expiresAt: new Date(expires_at).getTime() }
  tokenCache.set(cacheKeyBase, entry)
  return entry
}
