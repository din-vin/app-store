import { NextResponse, type NextRequest } from 'next/server'
import { and, eq, gt } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { githubApps, manifestStates } from '@/lib/db/schema'
import { encryptSecret, secretContext } from '@/lib/crypto'
import type { Permissions } from '@/lib/gh-proxy/config'

export const dynamic = 'force-dynamic'

type ManifestConversion = {
  id: number
  slug: string
  name: string
  html_url: string
  owner: { login: string; type: string }
  client_id: string
  client_secret: string
  webhook_secret: string | null
  pem: string
  permissions: Permissions
}

export async function GET(request: NextRequest) {
  const back = (error: string) => NextResponse.redirect(new URL(`/apps/new?error=${error}`, request.url))

  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user) return NextResponse.redirect(new URL('/sign-in', request.url))

  const code = request.nextUrl.searchParams.get('code') ?? ''
  const state = request.nextUrl.searchParams.get('state') ?? ''
  if (!/^[\w-]{1,100}$/.test(code) || !/^[\w-]{1,100}$/.test(state)) return back('state')

  // Single use: the state row is consumed before talking to GitHub.
  const [pending] = await db
    .delete(manifestStates)
    .where(
      and(
        eq(manifestStates.state, state),
        eq(manifestStates.userId, session.user.id),
        gt(manifestStates.expiresAt, new Date()),
      ),
    )
    .returning()
  if (!pending) return back('state')

  const res = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'github-oidc-app-proxy',
    },
  })
  if (!res.ok) {
    console.error('[setup] manifest conversion failed', res.status)
    return back('conversion')
  }
  const app = (await res.json()) as ManifestConversion
  const appId = String(app.id)

  if (app.owner.login.toLowerCase() !== pending.ownerLogin.toLowerCase()) {
    console.error('[setup] manifest owner mismatch', { expected: pending.ownerLogin, actual: app.owner.login })
    return back('owner')
  }

  await db.insert(githubApps).values({
    appId,
    slug: app.slug,
    name: app.name,
    ownerLogin: app.owner.login,
    ownerType: app.owner.type,
    htmlUrl: app.html_url,
    clientId: app.client_id,
    clientSecretEnc: encryptSecret(app.client_secret, secretContext(appId, 'client_secret')),
    webhookSecretEnc: app.webhook_secret
      ? encryptSecret(app.webhook_secret, secretContext(appId, 'webhook_secret'))
      : null,
    privateKeyEnc: encryptSecret(app.pem, secretContext(appId, 'private_key')),
    permissions: app.permissions,
    presets: pending.presets,
    createdBy: session.user.id,
  })

  return NextResponse.redirect(`${app.html_url}/installations/new`)
}
