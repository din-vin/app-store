'use client'

import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Permissions } from '@/lib/github-app'
import type { RuleState } from '@/app/apps/[appId]/actions'
import { LEVEL_RANK, PRESETS, type Preset } from '@/lib/presets'

type Level = Permissions[string]

const LEVELS = ['read', 'write', 'admin'] as const
const selectClass = 'h-8 rounded-md border border-input bg-background px-2 text-sm'

/** Limits a preset to what the app itself was granted, dropping permissions it lacks. */
function capPreset(preset: Preset, appPermissions: Permissions): Preset {
  const permissions: Permissions = {}
  for (const [name, level] of Object.entries(preset.permissions)) {
    const max = appPermissions[name]
    if (!max) continue
    permissions[name] = LEVEL_RANK[level] > LEVEL_RANK[max] ? max : level
  }
  return { ...preset, permissions }
}

function isPresetApplied(preset: Preset, permissions: Permissions) {
  return Object.entries(preset.permissions).every(
    ([name, level]) => permissions[name] && LEVEL_RANK[permissions[name]] >= LEVEL_RANK[level],
  )
}

type Props = {
  action: (prev: RuleState, formData: FormData) => Promise<RuleState>
  appPermissions: Permissions
  defaults: {
    ref: string
    repositoryIds: string
    repositories: string
    permissions: Permissions
    allPermissions: boolean
    installationMode: 'own' | 'all' | 'patterns'
    installationPatterns: string
    callerMode: 'owner' | 'all' | 'patterns'
    callerPatterns: string
  }
}

export function RuleForm({ action, appPermissions, defaults }: Props) {
  const [state, formAction, pending] = useActionState(action, {})
  const [scope, setScope] = useState(defaults.repositories === '*' ? 'all' : 'selected')
  const [installations, setInstallations] = useState(defaults.installationMode)
  const [callers, setCallers] = useState(defaults.callerMode)
  const [permissions, setPermissions] = useState<Permissions>(defaults.permissions)
  const [allPermissions, setAllPermissions] = useState(defaults.allPermissions)
  const permissionNames = Object.keys(appPermissions).sort()
  const presets = PRESETS.map((p) => capPreset(p, appPermissions)).filter((p) => Object.keys(p.permissions).length > 0)

  const setLevel = (name: string, level: string) =>
    setPermissions((current) => {
      const next = { ...current }
      if (level) next[name] = level as Level
      else delete next[name]
      return next
    })

  const togglePreset = (preset: Preset, on: boolean) =>
    setPermissions((current) => {
      const next = { ...current }
      if (on) {
        for (const [name, level] of Object.entries(preset.permissions)) {
          if (!next[name] || LEVEL_RANK[level] > LEVEL_RANK[next[name]]) next[name] = level
        }
        return next
      }
      // Fall back to whatever the other still-applied presets grant, so turning one off never strips them.
      const remaining = presets.filter((p) => p.id !== preset.id && isPresetApplied(p, current))
      for (const name of Object.keys(preset.permissions)) {
        let level: Level | undefined
        for (const p of remaining) {
          const l = p.permissions[name]
          if (l && (!level || LEVEL_RANK[l] > LEVEL_RANK[level])) level = l
        }
        if (level) next[name] = level
        else delete next[name]
      }
      return next
    })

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

      <div className="flex flex-col gap-2">
        <Label htmlFor="repositoryIds">Allowed repository IDs</Label>
        <Input
          id="repositoryIds"
          name="repositoryIds"
          required
          defaultValue={defaults.repositoryIds}
          placeholder="123456789, 987654321"
          className="font-mono text-xs"
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          Numeric GitHub repository IDs allowed to run this workflow. IDs are checked against the signed
          <code className="mx-1 font-mono">repository_id</code> claim, so recreating a repository under the same name
          does not restore access.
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
        <legend className="mb-2 text-sm font-medium">Repositories that can run it</legend>
        <div className="flex flex-col gap-2 text-sm">
          {(
            [
              ['owner', 'Repositories of the account that owns the workflow'],
              ['patterns', 'Repository globs'],
              ['all', 'Any repository'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="callers"
                value={value}
                checked={callers === value}
                onChange={() => setCallers(value)}
                className="accent-primary"
              />
              {label}
            </label>
          ))}
        </div>
        {callers === 'patterns' && (
          <Input
            name="callerPatterns"
            aria-label="Repository globs"
            defaultValue={defaults.callerPatterns}
            placeholder="acme/*, partner/deploy-bot"
            className="font-mono text-xs"
          />
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          A reusable workflow runs in the repository that calls it, so this decides who can use the rule. Leave it on the
          owner unless other accounts must call the workflow. <code className="font-mono">*</code> stays within owner or
          repository name.
        </p>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Installations</legend>
        <div className="flex flex-col gap-2 text-sm">
          {(
            [
              ['own', 'Only the calling account'],
              ['all', 'All installations'],
              ['patterns', 'Account globs'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="installations"
                value={value}
                checked={installations === value}
                onChange={() => setInstallations(value)}
                className="accent-primary"
              />
              {label}
            </label>
          ))}
        </div>
        {installations === 'patterns' && (
          <Input
            name="installationPatterns"
            aria-label="Account globs"
            defaultValue={defaults.installationPatterns}
            placeholder="acme, gh-*"
            className="font-mono text-xs"
          />
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          <code className="font-mono">*</code> in a glob matches any run of characters in the account login.
        </p>
      </fieldset>

      {presets.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Presets</legend>
          <div className="flex flex-wrap gap-2">
            {presets.map((preset) => (
              <label
                key={preset.id}
                title={preset.description}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm has-checked:border-foreground"
              >
                <input
                  type="checkbox"
                  checked={isPresetApplied(preset, permissions)}
                  onChange={(e) => togglePreset(preset, e.target.checked)}
                  className="size-4 accent-primary"
                />
                {preset.label}
              </label>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Combine presets to prefill the permissions below, then adjust any of them individually.
          </p>
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Token permissions</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="all_permissions"
            value="true"
            checked={allPermissions}
            onChange={(e) => setAllPermissions(e.target.checked)}
            className="size-4 accent-primary"
          />
          Every permission the installation has
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          The token is not limited to the list below. A workflow can ask for the same thing with{' '}
          <code className="font-mono">permissions: all</code>.
        </p>
        <div className={`grid gap-x-6 gap-y-2 sm:grid-cols-2 ${allPermissions ? 'hidden' : ''}`}>
          {permissionNames.map((name) => {
            const max = appPermissions[name]
            const allowed = LEVELS.slice(0, LEVELS.indexOf(max) + 1)
            return (
              <label key={name} className="flex items-center justify-between gap-3 text-sm">
                <span className="font-mono text-xs">{name}</span>
                <select
                  name={`perm:${name}`}
                  value={permissions[name] ?? ''}
                  onChange={(e) => setLevel(name, e.target.value)}
                  className={selectClass}
                >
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
