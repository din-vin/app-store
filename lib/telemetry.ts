import { SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api'

export const tracer = trace.getTracer('github-oidc-app-proxy')

type AttributeInput = Record<string, string | number | boolean | undefined | null>

function clean(attributes: AttributeInput): Attributes {
  const out: Attributes = {}
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null && value !== '') out[key] = value
  }
  return out
}

export function setSpanAttributes(attributes: AttributeInput, span: Span | undefined = trace.getActiveSpan()) {
  span?.setAttributes(clean(attributes))
}

export function currentTraceId(): string | undefined {
  const id = trace.getActiveSpan()?.spanContext().traceId
  return id && !/^0+$/.test(id) ? id : undefined
}

export async function withSpan<T>(name: string, attributes: AttributeInput, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, { attributes: clean(attributes) }, async (span) => {
    try {
      return await fn(span)
    } catch (err) {
      span.recordException(err as Error)
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error)?.message })
      throw err
    } finally {
      span.end()
    }
  })
}

export function log(level: 'info' | 'warn' | 'error', message: string, fields: Record<string, unknown> = {}) {
  const entry = { level, msg: message, trace_id: currentTraceId(), ...fields }
  console[level](JSON.stringify(entry))
}
