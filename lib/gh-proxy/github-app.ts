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
): Promise<{ token: string; expiresAt: number }> {
  const repositories = grant.repositories === '*' ? undefined : [...grant.repositories].sort()
  const cacheKeyBase = [
    app.appId,
    app.installationId ?? app.installationOwner ?? callerRepository,
    repositories?.join(',') ?? '*',
    permissionsKey(grant.permissions),
  ].join(':')

  const hit = tokenCache.get(cacheKeyBase)
  if (hit && hit.expiresAt - 60_000 > Date.now()) return hit

  const appJwt = await createAppJwt(app.appId, privateKeyPem)
  const installationId = await resolveInstallationId(app, appJwt, callerRepository)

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
