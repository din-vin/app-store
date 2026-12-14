import Link from 'next/link'
import { redirect } from 'next/navigation'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { createAppJwt } from '@/lib/github-app'
import { getGithubIdentity, githubGet, listManagedApps } from '@/lib/github-identity'

type Installation = { account?: { login: string } }

/**
 * GitHub's setup_url: find which of the signed-in user's managed apps owns this
 * installation, then open its configuration. Auth runs before any app JWT or
 * GitHub call so anonymous visitors cannot amplify work across every tenant app.
 */
export default async function InstalledPage({
  searchParams,
}: {
  searchParams: Promise<{ installation_id?: string }>
}) {
  const [identity, { installation_id }] = await Promise.all([getGithubIdentity(), searchParams])
  if (!installation_id || !/^\d+$/.test(installation_id)) redirect('/apps')

  const apps = await listManagedApps(identity)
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

  if (match) redirect(`/apps/${match.app.appId}?installed=1`)

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-6 py-20">
      <h1 className="text-balance text-2xl font-semibold tracking-tight">Installation not recognized</h1>
      <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
        This installation does not belong to an app you manage here. If you just installed an app, it may still be
        processing.
      </p>
      <Link href="/apps" className="text-sm font-medium underline underline-offset-4">
        Go to your apps
      </Link>
    </main>
  )
}
