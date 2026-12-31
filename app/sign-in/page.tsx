import { redirect } from 'next/navigation'
import { getSession } from '@/lib/github-identity'
import { GithubSignIn } from '@/components/github-sign-in'

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>
}) {
  const [session, { error }] = await Promise.all([getSession(), searchParams])
  if (session?.user && !error) redirect('/apps')

  return (
    <main className="mx-auto flex max-w-sm flex-col gap-6 px-6 py-20">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          Sign in with GitHub to create GitHub Apps and grant workflow permissions. You can only manage apps owned by
          your account or organizations you administer.
        </p>
      </div>
      {error && (
        <p role="alert" className="rounded-md border border-border p-3 text-sm text-destructive">
          {error === 'start'
            ? 'Could not start GitHub sign-in. Try again.'
            : 'app-store has no access to your GitHub organizations yet. Continue with GitHub and approve it.'}
        </p>
      )}
      <GithubSignIn />
    </main>
  )
}
