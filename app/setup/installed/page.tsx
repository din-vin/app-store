import { redirect } from 'next/navigation'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { createAppJwt } from '@/lib/gh-proxy/github-app'
import { getGithubIdentity, githubGet, listManagedApps } from '@/lib/github-identity'

/** GitHub's setup_url: find which of the user's apps owns this installation, then open its configuration. */
export default async function InstalledPage({
  searchParams,
}: {
  searchParams: Promise<{ installation_id?: string }>
}) {
  const [identity, { installation_id }] = await Promise.all([getGithubIdentity(), searchParams])
  if (!installation_id || !/^\d+$/.test(installation_id)) redirect('/apps')

  const apps = await listManagedApps(identity)
  let match: string | undefined
  for (const app of apps.toReversed()) {
    try {
      const jwt = await createAppJwt(app.appId, decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key')))
      await githubGet(`/app/installations/${installation_id}`, jwt)
      match = app.appId
      break
    } catch {
      // Not this app's installation.
    }
  }

  redirect(match ? `/apps/${match}?installed=1` : '/apps')
}
