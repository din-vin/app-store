'use client'

import { useRouter } from 'next/navigation'
import { signOut } from '@/lib/auth-client'

export function SignOutButton() {
  const router = useRouter()
  return (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground"
      onClick={async () => {
        await signOut()
        router.push('/sign-in')
        router.refresh()
      }}
    >
      Sign out
    </button>
  )
}
