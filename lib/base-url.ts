/** Canonical public URL; APP_BASE_URL matches the Auth0 SDK's setting. */
export function configuredBaseUrl(): string | undefined {
  const url =
    process.env.APP_BASE_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : process.env.V0_RUNTIME_URL)
  return url?.replace(/\/+$/, '')
}

/** Falls back to the forwarded host of the current request (dev previews). */
export function baseUrlFromHeaders(headers: Headers): string | undefined {
  const configured = configuredBaseUrl()
  if (configured) return configured
  const host = headers.get('x-forwarded-host') ?? headers.get('host')
  if (!host) return undefined
  const proto = headers.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto.split(',')[0]}://${host.split(',')[0]}`
}
