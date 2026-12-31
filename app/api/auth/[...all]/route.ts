import { getAuth, GITHUB_PROVIDER } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const CALLBACKS = new Set([`/api/auth/callback/${GITHUB_PROVIDER}`, `/api/auth/oauth2/callback/${GITHUB_PROVIDER}`])

/** Only the sign-in callback is public. Better Auth's other endpoints are not used, so they are not served. */
export async function GET(request: Request) {
  if (!CALLBACKS.has(new URL(request.url).pathname)) return new Response(null, { status: 404 })
  return getAuth().handler(request)
}
