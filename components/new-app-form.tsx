'use client'

import { useActionState, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PermissionBadges } from '@/components/permission-badges'
import { PRESETS, mergePresetPermissions } from '@/lib/presets'
import { startAppCreation, type CreateAppState } from '@/app/apps/actions'

const selectClass = 'h-9 rounded-md border border-input bg-background px-3 text-sm'

export function NewAppForm({ owners }: { owners: string[] }) {
  const [state, action, pending] = useActionState<CreateAppState, FormData>(startAppCreation, {})
  const [selected, setSelected] = useState<string[]>(['repo-reader'])
  const githubForm = useRef<HTMLFormElement>(null)
  const permissions = useMemo(() => mergePresetPermissions(selected), [selected])

  // The manifest must be POSTed to github.com, so submit a second form once the server prepared it.
  useEffect(() => {
    const form = githubForm.current
    if (!state.post || !form) return
    form.target = window.self !== window.top ? '_blank' : '_self'
    form.submit()
  }, [state])

  return (
    <>
      <form action={action} className="flex flex-col gap-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="owner">Owner</Label>
            <select id="owner" name="owner" className={selectClass} defaultValue={owners[1] ?? owners[0]}>
              {owners.map((o, i) => (
                <option key={o} value={o}>
                  {o}
                  {i === 0 ? ' (personal)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="name">App name</Label>
            <Input id="name" name="name" required maxLength={34} placeholder="acme-ci-bot" />
          </div>
        </div>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-medium">Permission presets</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PRESETS.map((preset) => (
              <label
                key={preset.id}
                className="flex cursor-pointer gap-3 rounded-lg border border-border p-3 has-checked:border-foreground"
              >
                <input
                  type="checkbox"
                  name="presets"
                  value={preset.id}
                  checked={selected.includes(preset.id)}
                  onChange={(e) =>
                    setSelected((s) => (e.target.checked ? [...s, preset.id] : s.filter((id) => id !== preset.id)))
                  }
                  className="mt-1 size-4 accent-primary"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{preset.label}</span>
                  <span className="text-xs leading-relaxed text-muted-foreground">{preset.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">The app will request</p>
          <PermissionBadges permissions={permissions} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            These are the most a workflow can ever get. Each workflow rule then requests a subset.
          </p>
        </div>

        {state.error && (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        )}

        <Button type="submit" disabled={pending || selected.length === 0} className="self-start">
          {pending ? 'Preparing...' : 'Create on GitHub'}
        </Button>
      </form>

      <form ref={githubForm} method="post" action={state.post?.action} className="hidden" aria-hidden="true">
        <input type="hidden" name="manifest" value={state.post?.manifest ?? ''} readOnly />
      </form>
    </>
  )
}
