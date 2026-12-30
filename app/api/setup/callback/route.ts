import { NextResponse, type NextRequest } from 'next/server'
import { and, eq, gt } from 'drizzle-orm'
import { auth0 } from '@/lib/auth0'
import { db, ensureSchema } from '@/lib/db'
import { githubApps, manifestStates } from '@/lib/db/schema'
import { encryptSecret, secretContext } from '@/lib/crypto'
import { importGitHubAppKey, kmsEnabled } from '@/lib/vercel-kms'
import type { Permissions } from '@/lib/github-app'
import { log, setSpanAttributes } from '@/lib/telemetry'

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
  const back = (error: string) => {
    setSpanAttributes({ 'setup.outcome': 'error', 'setup.error': error })
    log('warn', 'setup callback failed', { error })
    return NextResponse.redirect(new URL(`/apps/new?error=${error}`, request.url))
  }

  const session = await auth0.getSession()
  if (!session?.user) {
    setSpanAttributes({ 'setup.outcome': 'unauthenticated' })
    return NextResponse.redirect(new URL('/sign-in', request.url))
  }
  const userId = session.user.sub
  setSpanAttributes({ 'enduser.id': userId })

  const code = request.nextUrl.searchParams.get('code') ?? ''
  const state = request.nextUrl.searchParams.get('state') ?? ''
  if (!/^[\w-]{1,100}$/.test(code) || !/^[\w-]{1,100}$/.test(state)) return back('state')

  // Single use: the state row is consumed before talking to GitHub.
  const [pending] = await db
    .delete(manifestStates)
    .where(
      and(
        eq(manifestStates.state, state),
        eq(manifestStates.userId, userId),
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
    log('error', 'setup manifest conversion failed', {
      status: res.status,
      github_request_id: res.headers.get('x-github-request-id'),
    })
    return back('conversion')
  }
  const app = (await res.json()) as ManifestConversion
  const appId = String(app.id)
  setSpanAttributes({ 'gh_proxy.app_id': appId, 'github.app.owner': app.owner.login, 'github.app.slug': app.slug })

  if (app.owner.login.toLowerCase() !== pending.ownerLogin.toLowerCase()) {
    log('error', 'setup manifest owner mismatch', { expected: pending.ownerLogin, actual: app.owner.login })
    return back('owner')
  }

  // GitHub hands the key out once. If KMS refuses it, keep it encrypted here and say so on the app's page,
  // where it can be moved to KMS later, rather than leave an app nobody has a key for.
  let kmsIssuerId: string | null = null
  if (kmsEnabled()) {
    try {
      kmsIssuerId = await importGitHubAppKey(appId, app.pem)
    } catch (error) {
      log('error', 'setup kms import failed', { appId, error: error instanceof Error ? error.message : String(error) })
    }
  }

  await ensureSchema()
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
    privateKeyEnc: kmsIssuerId ? '' : encryptSecret(app.pem, secretContext(appId, 'private_key')),
    kmsIssuerId,
    permissions: app.permissions,
    presets: pending.presets,
    createdBy: userId,
  })

  setSpanAttributes({ 'setup.outcome': 'created', 'setup.key_store': kmsIssuerId ? 'kms' : 'database' })
  log('info', 'setup github app stored', { appId, owner: app.owner.login })
  if (kmsEnabled() && !kmsIssuerId) return NextResponse.redirect(new URL(`/apps/${appId}`, request.url))
  return NextResponse.redirect(`${app.html_url}/installations/new`)
}
