'use client'

import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Permissions } from '@/lib/gh-proxy/config'
import type { RuleState } from '@/app/apps/[appId]/actions'

const LEVELS = ['read', 'write', 'admin'] as const
const selectClass = 'h-8 rounded-md border border-input bg-background px-2 text-sm'

type Props = {
  action: (prev: RuleState, formData: FormData) => Promise<RuleState>
  appPermissions: Permissions
  defaults: { ref: string; repositories: string; permissions: Permissions }
}

export function RuleForm({ action, appPermissions, defaults }: Props) {
  const [state, formAction, pending] = useActionState(action, {})
  const [scope, setScope] = useState(defaults.repositories === '*' ? 'all' : 'selected')
  const permissionNames = Object.keys(appPermissions).sort()

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="ref">job_workflow_ref</Label>
        <Input
          id="ref"
          name="ref"
          required
          defaultValue={defaults.ref}
          placeholder="acme/platform/.github/workflows/release.yml@refs/heads/main"
          className="font-mono text-xs"
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          Exact ref, or a pattern: <code className="font-mono">*</code> stays within one path segment,{' '}
          <code className="font-mono">**</code> matches anything.
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Repositories the token can access</legend>
        <div className="flex flex-wrap gap-4 text-sm">
          {(['selected', 'all'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="scope"
                value={value}
                checked={scope === value}
                onChange={() => setScope(value)}
                className="accent-primary"
              />
              {value === 'all' ? 'All installed repositories' : 'Selected repositories'}
            </label>
          ))}
        </div>
        {scope === 'selected' && (
          <Input
            name="repositories"
            aria-label="Repository names"
            defaultValue={defaults.repositories === '*' ? '' : defaults.repositories}
            placeholder="platform, infra"
            className="font-mono text-xs"
          />
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Token permissions</legend>
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {permissionNames.map((name) => {
            const max = appPermissions[name]
            const allowed = LEVELS.slice(0, LEVELS.indexOf(max) + 1)
            return (
              <label key={name} className="flex items-center justify-between gap-3 text-sm">
                <span className="font-mono text-xs">{name}</span>
                <select name={`perm:${name}`} defaultValue={defaults.permissions[name] ?? ''} className={selectClass}>
                  <option value="">none</option>
                  {allowed.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving...' : 'Save workflow rule'}
        </Button>
        <p aria-live="polite" className="text-sm">
          {state.error && <span className="text-destructive">{state.error}</span>}
          {state.saved && <span className="text-muted-foreground">Saved.</span>}
        </p>
      </div>
    </form>
  )
}
