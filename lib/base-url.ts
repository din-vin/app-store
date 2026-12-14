/** Canonical public URL, same cascade Better Auth uses. */
export function configuredBaseUrl(): string | undefined {
  const url =
    process.env.BETTER_AUTH_URL ??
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
