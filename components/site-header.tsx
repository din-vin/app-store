import Link from 'next/link'
import { getSession } from '@/lib/github-identity'
import { SignOutButton } from '@/components/sign-out-button'

export async function SiteHeader() {
  const session = await getSession()
  return (
    <header className="border-b border-border">
      <nav className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-3 text-sm">
        <Link href="/" className="font-mono font-medium">
          gh-app-token
        </Link>
        <div className="flex items-center gap-4">
          <Link href="/" className="text-muted-foreground hover:text-foreground">
            Docs
          </Link>
          <Link href="/apps" className="text-muted-foreground hover:text-foreground">
            Apps
          </Link>
          <Link href="/audit" className="text-muted-foreground hover:text-foreground">
            Audit
          </Link>
          {session?.user ? (
            <SignOutButton />
          ) : (
            <Link href="/sign-in" className="text-muted-foreground hover:text-foreground">
              Sign in
            </Link>
          )}
        </div>
      </nav>
    </header>
  )
}
