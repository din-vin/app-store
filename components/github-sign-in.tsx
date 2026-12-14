'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { signIn } from '@/lib/auth-client'

export function GithubSignIn() {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [openedTab, setOpenedTab] = useState(false)
  const [error, setError] = useState<string>()

  async function start() {
    setPending(true)
    setError(undefined)
    // GitHub refuses to render inside iframes (such as the v0 preview), so open it in a new tab there.
    const inFrame = window.self !== window.top
    const { data, error } = await signIn.social({ provider: 'github', callbackURL: '/apps', disableRedirect: inFrame })
    setPending(false)
    if (error) {
      setError('Could not start GitHub sign-in. Try again.')
      return
    }
    if (inFrame && data?.url) {
      window.open(data.url, '_blank', 'noopener')
      setOpenedTab(true)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Button onClick={start} disabled={pending} className="w-full">
        {pending ? 'Redirecting...' : 'Continue with GitHub'}
      </Button>
      {openedTab && (
        <Button variant="outline" className="w-full" onClick={() => router.push('/apps')}>
          {"I've finished signing in"}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
