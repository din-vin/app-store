import Link from 'next/link'
import { redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { githubApps } from '@/lib/db/schema'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { createAppJwt } from '@/lib/gh-proxy/github-app'
import { canManageApp, getGithubIdentity, getSession, githubGet } from '@/lib/github-identity'

type Installation = { account?: { login: string } }

/**
 * GitHub's setup_url. Whoever installs the app may not use this site, so the
 * installation is confirmed without sign-in; managers are sent on to the app's configuration.
 */
export default async function InstalledPage({
  searchParams,
}: {
  searchParams: Promise<{ installation_id?: string }>
}) {
  const { installation_id } = await searchParams
  if (!installation_id || !/^\d+$/.test(installation_id)) redirect('/apps')

  const apps = await db.select().from(githubApps).orderBy(githubApps.createdAt)
  let match: { app: (typeof apps)[number]; installation: Installation } | undefined
  for (const app of apps.toReversed()) {
    try {
      const jwt = await createAppJwt(app.appId, decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key')))
      const installation = await githubGet<Installation>(`/app/installations/${installation_id}`, jwt)
      match = { app, installation }
      break
    } catch {
      // Not this app's installation.
    }
  }

  const session = await getSession()
  if (match && session?.user) {
    const identity = await getGithubIdentity()
    if (canManageApp(identity, match.app)) redirect(`/apps/${match.app.appId}?installed=1`)
  }

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-6 py-20">
      <h1 className="text-balance text-2xl font-semibold tracking-tight">
        {match ? 'Installation complete' : 'Installation not recognized'}
      </h1>
      <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
        {match
          ? `${match.app.slug} is now installed${match.installation.account ? ` on ${match.installation.account.login}` : ''}. You can close this page.`
          : 'This installation does not belong to an app managed here. If you just installed an app, it may still be processing.'}
      </p>
      <Link href="/apps" className="text-sm font-medium underline underline-offset-4">
        Go to your apps
      </Link>
    </main>
  )
}
