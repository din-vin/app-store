import { Hono } from 'hono'
import { env } from 'hono/adapter'
import { proxy } from 'hono/proxy'
import { HTTPException } from 'hono/http-exception'
import { ConfigError, GITHUB_API_ORIGIN, getPrivateKey, loadApps, type ProxyEnv } from './config'
import { githubOidcAuth, type GithubOidcClaims } from './oidc'
import { isSubjectAllowed } from './subject'
import { getInstallationToken } from './github-app'

type AppEnv = { Variables: { jwtPayload: GithubOidcClaims } }

const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'x-github-api-version', 'if-none-match', 'if-modified-since']

export const app = new Hono<AppEnv>().basePath('/api')

app.get('/health', (c) => c.json({ ok: true }))

const appRoutes = new Hono<AppEnv>()

appRoutes.use(
  githubOidcAuth((appId, envVars) => {
    const config = appId ? loadApps(envVars).get(appId) : undefined
    return config?.audience ?? envVars.OIDC_AUDIENCE
  }),
)

appRoutes.all('/*', async (c) => {
  const envVars = env<ProxyEnv>(c)
  const appId = c.req.param('appId') ?? ''
  const claims = c.get('jwtPayload')
  const appConfig = loadApps(envVars).get(appId)

  if (!appConfig || typeof claims.sub !== 'string' || !isSubjectAllowed(claims.sub, appConfig.allowedSubjects)) {
    console.warn('[gh-proxy] denied', { appId, sub: claims.sub })
    return c.json({ error: 'Subject is not allowed to use this GitHub App' }, 403)
  }
  if (typeof claims.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(claims.repository)) {
    return c.json({ error: 'Token is missing a valid repository claim' }, 403)
  }

  const token = await getInstallationToken(appConfig, getPrivateKey(envVars, appId), claims.repository)

  const incoming = new URL(c.req.url)
  const prefix = `/api/${appId}`
  const githubPath = incoming.pathname.slice(prefix.length) || '/'
  const target = new URL(githubPath + incoming.search, GITHUB_API_ORIGIN)
  if (target.origin !== GITHUB_API_ORIGIN) {
    return c.json({ error: 'Invalid target path' }, 400)
  }

  const headers: Record<string, string> = {
    'user-agent': 'github-oidc-app-proxy',
    'x-github-api-version': '2022-11-28',
    accept: 'application/vnd.github+json',
  }
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = c.req.header(name)
    if (value) headers[name] = value
  }
  headers.authorization = `Bearer ${token}`

  const hasBody = !['GET', 'HEAD'].includes(c.req.method)
  const res = await proxy(target, {
    method: c.req.method,
    headers,
    body: hasBody ? c.req.raw.body : undefined,
    // Required by undici when streaming a request body.
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit)
  res.headers.delete('set-cookie')
  return res
})

app.route('/:appId', appRoutes)

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  if (err instanceof ConfigError) {
    console.error('[gh-proxy] configuration error:', err.message)
    return c.json({ error: 'Proxy is misconfigured' }, 500)
  }
  console.error('[gh-proxy] unexpected error', err)
  return c.json({ error: 'Internal error' }, 500)
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))
