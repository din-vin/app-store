import { get } from '@vercel/blob'
import { eq } from 'drizzle-orm'
import { authorizeAuditCaller, readAppId, readBearer } from '@/lib/audit-oidc'
import { db, ensureAuditUploadsTable } from '@/lib/db'
import { auditUploads } from '@/lib/db/schema'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** GET /api/audit/:id/content — stream a pending upload after OIDC auth. */
export async function GET(req: Request, { params }: Params) {
  await ensureAuditUploadsTable()
  const { id } = await params
  const bearer = readBearer(req)
  const appId = readAppId(req)
  const authorized = await authorizeAuditCaller(req, appId, bearer)
  if (!authorized.ok) return authorized.response

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return Response.json({ error: 'BLOB_READ_WRITE_TOKEN is not configured' }, { status: 503 })
  }

  const [row] = await db.select().from(auditUploads).where(eq(auditUploads.id, id))
  if (!row || row.status !== 'pending') {
    return Response.json({ error: 'upload not found' }, { status: 404 })
  }

  const result = await get(row.blobUrl, { access: 'private', token: process.env.BLOB_READ_WRITE_TOKEN })
  if (!result || result.statusCode !== 200 || !result.stream) {
    return Response.json({ error: 'blob missing' }, { status: 404 })
  }

  return new Response(result.stream, {
    headers: {
      'content-type': row.contentType || 'application/octet-stream',
      'content-disposition': `attachment; filename="${row.filename}"`,
      'x-org-id': row.orgId,
      'x-org-login': row.orgLogin,
      'cache-control': 'no-store',
    },
  })
}
