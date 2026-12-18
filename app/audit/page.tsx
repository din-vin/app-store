import { eq, desc } from 'drizzle-orm'
import { AuditUploadForm } from '@/components/audit-upload-form'
import { db, ensureAuditUploadsTable } from '@/lib/db'
import { auditUploads } from '@/lib/db/schema'
import { getGithubIdentity } from '@/lib/github-identity'

export const dynamic = 'force-dynamic'

export default async function AuditPage() {
  const identity = await getGithubIdentity()
  await ensureAuditUploadsTable()
  const allowed = new Set(identity.adminOrgs.map((org) => org.toLowerCase()))
  const rows = await db
    .select()
    .from(auditUploads)
    .where(eq(auditUploads.status, 'pending'))
    .orderBy(desc(auditUploads.createdAt))
  const pending = rows.filter((row) => allowed.has(row.orgLogin.toLowerCase()))

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Audit log upload</h1>
        <p className="text-sm text-muted-foreground">
          Drop a GitHub org audit / security log export. A DFIR workflow pulls pending files over OIDC, indexes them
          under <span className="font-mono">github-orgs</span> / <span className="font-mono">github-repos</span>, then
          deletes the blob.
        </p>
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-mono">{identity.login}</span>
          {identity.adminOrgs.length > 0 && <> · admin of {identity.adminOrgs.join(', ')}</>}
        </p>
      </div>

      <AuditUploadForm orgs={identity.adminOrgs} />

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Pending for your orgs</h2>
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pending uploads.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {pending.map((row) => (
              <li key={row.id} className="flex flex-col gap-1 px-3 py-2 text-sm">
                <span className="font-mono text-xs">{row.orgLogin}</span>
                <span>
                  {row.filename} · {row.byteSize} bytes · {row.createdAt.toISOString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  )
}
