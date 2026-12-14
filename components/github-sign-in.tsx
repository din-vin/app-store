'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { signIn } from '@/lib/auth-client'

export function GithubSignIn({ autoStart = false }: { autoStart?: boolean }) {
  const [pending, setPending] = useState(false)
  const [openedTab, setOpenedTab] = useState(false)
  const [error, setError] = useState<string>()
  const autoStarted = useRef(false)

  async function startRedirect() {
    setPending(true)
    setError(undefined)
    const { error } = await signIn.social({ provider: 'github', callbackURL: '/apps' })
    if (error) {
      setPending(false)
      setError('Could not start GitHub sign-in. Try again.')
    }
  }

  function start() {
    // GitHub can't render in iframes, and cookies set inside an iframe are isolated from a new tab,
    // so the whole OAuth flow (state cookie, redirect, callback) must run in one top-level tab.
    if (window.self !== window.top) {
      window.open('/sign-in?start=1', '_blank')
      setOpenedTab(true)
      return
    }
    void startRedirect()
  }

  useEffect(() => {
    if (!autoStart || autoStarted.current || window.self !== window.top) return
    autoStarted.current = true
    void startRedirect()
  }, [autoStart])

  return (
    <div className="flex flex-col gap-3">
      <Button onClick={start} disabled={pending} className="w-full">
        {pending ? 'Redirecting to GitHub...' : 'Continue with GitHub'}
      </Button>
      {openedTab && (
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          Sign-in opened in a new tab. Finish there and keep using the app in that tab; this embedded preview
          can&apos;t share its session.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
