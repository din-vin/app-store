import { del } from '@vercel/blob'
import { eq } from 'drizzle-orm'
import { authorizeAuditCaller, readAppId, readBearer } from '@/lib/audit-oidc'
import { db, ensureAuditUploadsTable } from '@/lib/db'
import { auditUploads } from '@/lib/db/schema'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** POST /api/audit/:id/complete — mark pending upload consumed and delete the blob. */
export async function POST(req: Request, { params }: Params) {
  await ensureAuditUploadsTable()
  const { id } = await params
  const bearer = readBearer(req)
  const appId = readAppId(req)
  const authorized = await authorizeAuditCaller(req, appId, bearer)
  if (!authorized.ok) return authorized.response

  const [row] = await db.select().from(auditUploads).where(eq(auditUploads.id, id))
  if (!row) return Response.json({ error: 'upload not found' }, { status: 404 })
  if (row.status !== 'pending') return Response.json({ ok: true, status: row.status })

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await del(row.blobUrl, { token: process.env.BLOB_READ_WRITE_TOKEN }).catch(() => undefined)
  }

  await db
    .update(auditUploads)
    .set({ status: 'consumed', consumedAt: new Date() })
    .where(eq(auditUploads.id, id))

  return Response.json({ ok: true, id, status: 'consumed' })
}
