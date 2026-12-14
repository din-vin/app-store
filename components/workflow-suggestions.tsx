import Link from 'next/link'
import { discoverWorkflows, type Discovery } from '@/lib/workflow-discovery'
import type { githubApps } from '@/lib/db/schema'

export async function WorkflowSuggestions({
  app,
  configuredRefs,
}: {
  app: typeof githubApps.$inferSelect
  configuredRefs: string[]
}) {
  let discovery: Discovery
  try {
    discovery = await discoverWorkflows(app)
  } catch (error) {
    console.error('[setup] workflow discovery failed', error)
    return <p className="text-sm text-muted-foreground">Could not load workflows from GitHub.</p>
  }

  if (!discovery.installed) {
    return (
      <p className="text-sm text-muted-foreground">
        The app is not installed yet.{' '}
        <a href={`${app.htmlUrl}/installations/new`} className="font-medium text-foreground underline">
          Install it on {app.ownerLogin}
        </a>{' '}
        to discover workflows.
      </p>
    )
  }

  const suggestions = discovery.suggestions.filter((s) => !configuredRefs.includes(s.ref))
  if (suggestions.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No new workflows found across {discovery.repositoryCount} installed repositor
        {discovery.repositoryCount === 1 ? 'y' : 'ies'}.
      </p>
    )
  }

  return (
    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
      {suggestions.map((s) => (
        <li key={s.ref} className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{s.name}</span>
            <span className="break-all font-mono text-xs text-muted-foreground">{s.ref}</span>
          </div>
          <Link
            href={`?ref=${encodeURIComponent(s.ref)}&repo=${encodeURIComponent(s.repository)}#rule`}
            className="text-sm font-medium underline"
          >
            Configure
          </Link>
        </li>
      ))}
    </ul>
  )
}
