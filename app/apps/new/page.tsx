import { getGithubIdentity } from '@/lib/github-identity'
import { kmsEnabled } from '@/lib/vercel-kms'
import { NewAppForm } from '@/components/new-app-form'

const ERRORS: Record<string, string> = {
  state: 'The setup link expired or was already used. Start again.',
  conversion: 'GitHub did not return the new app credentials. Start again.',
  owner: 'The app was created under a different owner than you selected.',
}

export default async function NewAppPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [identity, { error }] = await Promise.all([getGithubIdentity(), searchParams])

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Create a GitHub App</h1>
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          We send GitHub an app manifest. After you confirm on GitHub, {kmsEnabled() ? 'its private key goes into Vercel KMS' : 'its credentials are encrypted and stored here'}, and
          you are taken to install the app.
        </p>
      </div>
      {error && ERRORS[error] && (
        <p role="alert" className="rounded-md border border-border p-3 text-sm text-destructive">
          {ERRORS[error]}
        </p>
      )}
      <NewAppForm owners={[identity.login, ...identity.adminOrgs]} />
    </main>
  )
}
