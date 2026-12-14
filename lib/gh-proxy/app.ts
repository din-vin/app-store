import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { trace } from '@opentelemetry/api'
import { ConfigError } from './config'
import { listAllInstallations, listAppInstallations, tokenExchange } from './token-exchange'
import { currentTraceId, log } from '@/lib/telemetry'

export const app = new Hono().basePath('/api')

app.use('*', async (c, next) => {
  await next()
  const traceId = currentTraceId()
  if (traceId) c.res.headers.set('x-trace-id', traceId)
})

app.get('/health', (c) => c.json({ ok: true }))

app.post('/token', tokenExchange)
app.get('/apps/:app_id/installations', listAppInstallations)
app.get('/installations', listAllInstallations)

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  trace.getActiveSpan()?.recordException(err)
  if (err instanceof ConfigError) {
    log('error', 'token service configuration error', { error: err.message })
    return c.json({ error: 'server_error', error_description: 'Service is misconfigured', trace_id: currentTraceId() }, 500)
  }
  log('error', 'token service unexpected error', { error: err.message, stack: err.stack })
  return c.json({ error: 'server_error', error_description: 'Internal error', trace_id: currentTraceId() }, 500)
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))
