'use client'

import { useState } from 'react'
import { buttonVariants } from '@/components/ui/button'

type Props = {
  orgs: string[]
}

export function AuditUploadForm({ orgs }: Props) {
  const [org, setOrg] = useState(orgs[0] || '')
  const [status, setStatus] = useState<string>('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    if (!data.get('org')) data.set('org', org)
    setBusy(true)
    setStatus('Uploading…')
    try {
      const res = await fetch('/api/audit', { method: 'POST', body: data })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus(body.error || `Upload failed (${res.status})`)
        return
      }
      setStatus(`Queued ${body.filename} for ${body.org_login} (${body.bytes} bytes)`)
      form.reset()
      setOrg(orgs[0] || '')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Upload failed')
    } finally {
      setBusy(false)
    }
  }

  if (orgs.length === 0) {
    return (
      <p className="rounded-md border border-border p-3 text-sm text-muted-foreground">
        No organization admin memberships on this sign-in. Sign out and back in with org access, then retry.
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-lg border border-border p-4">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Organization</span>
        <select
          name="org"
          value={org}
          onChange={(event) => setOrg(event.target.value)}
          className="h-9 rounded-md border border-border bg-background px-2"
          required
        >
          {orgs.map((login) => (
            <option key={login} value={login}>
              {login}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Audit / security log export</span>
        <input
          name="file"
          type="file"
          accept=".json,.jsonl,.ndjson,.csv,.txt,application/json,text/csv,text/plain"
          className="text-sm"
          required
        />
        <span className="text-xs text-muted-foreground">
          Download from GitHub org Settings → Archive or Audit log, then upload here (max 50&nbsp;MB).
        </span>
      </label>
      <button type="submit" disabled={busy} className={buttonVariants()}>
        {busy ? 'Uploading…' : 'Upload'}
      </button>
      {status ? (
        <p role="status" className="font-mono text-xs text-muted-foreground">
          {status}
        </p>
      ) : null}
    </form>
  )
}
