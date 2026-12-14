import Link from 'next/link'
import { count, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { workflowRules } from '@/lib/db/schema'
import { getGithubIdentity, listManagedApps } from '@/lib/github-identity'
import { buttonVariants } from '@/components/ui/button'

export default async function AppsPage() {
  const identity = await getGithubIdentity()
  const apps = await listManagedApps(identity)
  const ruleCounts = apps.length
    ? await db
        .select({ appId: workflowRules.appId, total: count() })
        .from(workflowRules)
        .where(
          inArray(
            workflowRules.appId,
            apps.map((a) => a.appId),
          ),
        )
        .groupBy(workflowRules.appId)
    : []

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">GitHub Apps</h1>
          <p className="text-sm text-muted-foreground">
            Signed in as <span className="font-mono">{identity.login}</span>
            {identity.adminOrgs.length > 0 && <> &middot; admin of {identity.adminOrgs.join(', ')}</>}
          </p>
        </div>
        <Link href="/apps/new" className={buttonVariants()}>
          Create GitHub App
        </Link>
      </div>

      {!identity.orgAdminVerified && (
        <p role="status" className="rounded-md border border-border p-3 text-sm text-muted-foreground">
          GitHub did not confirm private organization admin access for this sign-in. Sign out and sign in again, and
          allow organization access, to manage organization apps that are missing here.
        </p>
      )}

      {apps.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-8 text-center">
          <p className="font-medium">No apps yet</p>
          <p className="text-sm text-muted-foreground">
            Create a GitHub App from a permission preset, install it, then choose which workflows may use it.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {apps.map((app) => {
            const rules = ruleCounts.find((r) => r.appId === app.appId)?.total ?? 0
            return (
              <li key={app.appId}>
                <Link
                  href={`/apps/${app.appId}`}
                  className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted"
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{app.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {app.ownerLogin} &middot; app {app.appId}
                    </span>
                  </div>
                  <span className="text-sm text-muted-foreground">
                    {rules} workflow{rules === 1 ? '' : 's'}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
