import { Hono } from 'hono'
import { env } from 'hono/adapter'
import { proxy } from 'hono/proxy'
import { HTTPException } from 'hono/http-exception'
import { ConfigError, GITHUB_API_ORIGIN, loadApps, type ProxyEnv } from './config'
import { resolveApp } from './store'
import { baseUrlFromHeaders } from '@/lib/base-url'
import { githubOidcAuth, type GithubOidcClaims } from './oidc'
import { getInstallationToken } from './github-app'
import { authorize } from './authorize'
import { tokenExchange } from './token-exchange'
import { trace } from '@opentelemetry/api'
import { currentTraceId, log, setSpanAttributes, withSpan } from '@/lib/telemetry'

type AppEnv = { Variables: { jwtPayload: GithubOidcClaims } }

const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'x-github-api-version', 'if-none-match', 'if-modified-since']

export const app = new Hono<AppEnv>().basePath('/api')

app.use('*', async (c, next) => {
  await next()
  const traceId = currentTraceId()
  if (traceId) c.res.headers.set('x-trace-id', traceId)
})

app.get('/health', (c) => c.json({ ok: true }))

app.post('/token', tokenExchange)

const appRoutes = new Hono<AppEnv>()

appRoutes.use(
  githubOidcAuth((appId, envVars, request) => {
    const config = appId && envVars.GITHUB_APPS ? loadApps(envVars).get(appId) : undefined
    // Default audience: this service's public URL.
    return config?.audience ?? envVars.OIDC_AUDIENCE ?? baseUrlFromHeaders(request.headers)
  }),
)

appRoutes.all('/*', async (c) => {
  const envVars = env<ProxyEnv>(c)
  const appId = c.req.param('appId') ?? ''
  const claims = c.get('jwtPayload')
  setSpanAttributes({
    'gh_proxy.app_id': appId,
    'gh_proxy.method': c.req.method,
    'github.oidc.repository': claims.repository,
    'github.oidc.repository_owner': claims.repository_owner,
    'github.oidc.ref': claims.ref,
    'github.oidc.workflow_ref': claims.job_workflow_ref,
    'github.oidc.run_id': claims.run_id,
    'github.oidc.sub': claims.sub,
  })

  const resolved = await withSpan('gh_proxy.resolve_app', { 'gh_proxy.app_id': appId }, () =>
    resolveApp(appId, envVars),
  )

  if (!resolved) {
    setSpanAttributes({ 'gh_proxy.decision': 'deny', 'gh_proxy.deny_reason': 'unknown_app' })
    log('warn', 'gh-proxy denied', { appId, reason: 'Unknown GitHub App', sub: claims.sub })
    return c.json({ error: 'Unknown GitHub App' }, 403)
  }
  const appConfig = resolved.config
  const decision = authorize(appConfig, claims)
  if (!decision.ok) {
    setSpanAttributes({ 'gh_proxy.decision': 'deny', 'gh_proxy.deny_reason': decision.reason })
    log('warn', 'gh-proxy denied', {
      appId,
      reason: decision.reason,
      sub: claims.sub,
      job_workflow_ref: claims.job_workflow_ref,
    })
    return c.json({ error: decision.reason }, 403)
  }
  setSpanAttributes({ 'gh_proxy.decision': 'allow' })

  const token = await withSpan(
    'gh_proxy.installation_token',
    { 'gh_proxy.app_id': appId, 'github.oidc.repository': claims.repository },
    () => getInstallationToken(appConfig, resolved.privateKey, claims.repository, decision.grant),
  )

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
  const res = await withSpan(
    'gh_proxy.upstream',
    { 'http.request.method': c.req.method, 'gh_proxy.github_path': githubPath },
    async (span) => {
      const upstream = await proxy(target, {
        method: c.req.method,
        headers,
        body: hasBody ? c.req.raw.body : undefined,
        // Required by undici when streaming a request body.
        ...(hasBody ? { duplex: 'half' } : {}),
      } as RequestInit)
      setSpanAttributes(
        {
          'http.response.status_code': upstream.status,
          'github.request_id': upstream.headers.get('x-github-request-id'),
          'github.ratelimit.remaining': upstream.headers.get('x-ratelimit-remaining'),
        },
        span,
      )
      return upstream
    },
  )
  res.headers.delete('set-cookie')
  return res
})

app.route('/:appId', appRoutes)

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  trace.getActiveSpan()?.recordException(err)
  if (err instanceof ConfigError) {
    log('error', 'gh-proxy configuration error', { error: err.message })
    return c.json({ error: 'Proxy is misconfigured', trace_id: currentTraceId() }, 500)
  }
  log('error', 'gh-proxy unexpected error', { error: err.message, stack: err.stack })
  return c.json({ error: 'Internal error', trace_id: currentTraceId() }, 500)
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))
