import { authorizeCaller, proxyEnv } from '@/app/api/oidc'

const NUMERIC_ID = /^\d+$/

/** Bearer token from Authorization, or `subject_token` query/body for curl-friendly calls. */
export function readBearer(req: Request): string {
  const header = req.headers.get('authorization') || ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  if (match) return match[1].trim()
  return ''
}

export function readAppId(req: Request, params?: Record<string, string>): string {
  const url = new URL(req.url)
  return (params?.app_id || url.searchParams.get('app_id') || req.headers.get('x-app-id') || '').trim()
}

/** Authorize a GitHub Actions OIDC caller the same way /api/token does. */
export async function authorizeAuditCaller(req: Request, appId: string, oidcToken: string) {
  if (!NUMERIC_ID.test(appId)) {
    return { ok: false as const, response: Response.json({ error: 'app_id must be numeric' }, { status: 400 }) }
  }
  if (!oidcToken) {
    return { ok: false as const, response: Response.json({ error: 'Bearer OIDC token required' }, { status: 401 }) }
  }
  const env = proxyEnv()
  const authorized = await authorizeCaller(req, env, appId, oidcToken, 401)
  if (!authorized.ok) return authorized
  return authorized
}
