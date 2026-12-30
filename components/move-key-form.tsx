'use client'

import { useActionState } from 'react'
import { Button } from '@/components/ui/button'
import type { MoveKeyState } from '@/app/apps/[appId]/actions'

export function MoveKeyForm({ action }: { action: (prev: MoveKeyState) => Promise<MoveKeyState> }) {
  const [state, submit, pending] = useActionState(action, {})
  return (
    <form action={submit} className="flex flex-col items-start gap-2">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? 'Moving...' : 'Move key to Vercel KMS'}
      </Button>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
    </form>
  )
}
