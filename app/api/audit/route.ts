import { randomUUID } from 'crypto'
import { put } from '@vercel/blob'
import { desc, eq } from 'drizzle-orm'
import { getGithubTokenForAuth0User } from '@/lib/auth0-management'
import { authorizeAuditCaller, readAppId, readBearer } from '@/lib/audit-oidc'
import { db, ensureAuditUploadsTable } from '@/lib/db'
import { auditUploads } from '@/lib/db/schema'
import { canManageOwner, getGithubIdentity, getSession, githubGet } from '@/lib/github-identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BYTES = 50 * 1024 * 1024

type GithubOrg = { id: number; login: string }

/**
 * POST /api/audit — org admin uploads a GitHub audit/security log export.
 * multipart fields: `file`, `org` (login or numeric id).
 *
 * GET /api/audit — list pending uploads.
 * - Browser session: uploads for orgs the user administers.
 * - GitHub Actions OIDC (`Authorization: Bearer` + `app_id`): all pending (workflow rule must allow).
 */
export async function GET(req: Request) {
  await ensureAuditUploadsTable()
  const bearer = readBearer(req)
  const appId = readAppId(req)

  if (bearer) {
    const authorized = await authorizeAuditCaller(req, appId, bearer)
    if (!authorized.ok) return authorized.response
    const rows = await db
      .select()
      .from(auditUploads)
      .where(eq(auditUploads.status, 'pending'))
      .orderBy(desc(auditUploads.createdAt))
    return Response.json({
      uploads: rows.map((row) => ({
        id: row.id,
        org_id: row.orgId,
        org_login: row.orgLogin,
        filename: row.filename,
        content_type: row.contentType,
        bytes: Number(row.byteSize),
        created_at: row.createdAt.toISOString(),
      })),
    })
  }

  const identity = await getGithubIdentity()
  const rows = await db
    .select()
    .from(auditUploads)
    .where(eq(auditUploads.status, 'pending'))
    .orderBy(desc(auditUploads.createdAt))
  const allowed = new Set(identity.adminOrgs.map((org) => org.toLowerCase()))
  return Response.json({
    uploads: rows
      .filter((row) => allowed.has(row.orgLogin.toLowerCase()))
      .map((row) => ({
        id: row.id,
        org_id: row.orgId,
        org_login: row.orgLogin,
        filename: row.filename,
        content_type: row.contentType,
        bytes: Number(row.byteSize),
        created_at: row.createdAt.toISOString(),
      })),
  })
}

export async function POST(req: Request) {
  await ensureAuditUploadsTable()
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return Response.json({ error: 'BLOB_READ_WRITE_TOKEN is not configured' }, { status: 503 })
  }

  const identity = await getGithubIdentity()
  const session = await getSession()
  const form = await req.formData().catch(() => null)
  if (!form) return Response.json({ error: 'expected multipart form data' }, { status: 400 })

  const orgField = String(form.get('org') || '').trim()
  const file = form.get('file')
  if (!orgField) return Response.json({ error: 'org is required' }, { status: 400 })
  if (!(file instanceof File)) return Response.json({ error: 'file is required' }, { status: 400 })
  if (file.size <= 0) return Response.json({ error: 'file is empty' }, { status: 400 })
  if (file.size > MAX_BYTES) {
    return Response.json({ error: `file exceeds ${MAX_BYTES} byte limit` }, { status: 413 })
  }

  const accessToken = await getGithubTokenForAuth0User(identity.userId)
  if (!accessToken) return Response.json({ error: 'GitHub token unavailable' }, { status: 401 })

  let org: GithubOrg
  try {
    if (/^\d+$/.test(orgField)) {
      const body = await githubGet<{ id: number; login: string }>(`/organizations/${orgField}`, accessToken)
      org = { id: body.id, login: body.login }
    } else {
      const body = await githubGet<{ id: number; login: string }>(`/orgs/${encodeURIComponent(orgField)}`, accessToken)
      org = { id: body.id, login: body.login }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'org lookup failed'
    return Response.json({ error: message }, { status: 400 })
  }

  if (!canManageOwner(identity, org.login)) {
    return Response.json({ error: 'not an admin of that organization' }, { status: 403 })
  }

  const id = randomUUID()
  const safeName = file.name.replace(/[^\w.\-]+/g, '_').slice(0, 120) || 'audit.json'
  const pathname = `audit/${org.id}/${id}/${safeName}`
  const bytes = Buffer.from(await file.arrayBuffer())
  const contentType = file.type || 'application/octet-stream'

  const blob = await put(pathname, bytes, {
    access: 'private',
    contentType,
    token: process.env.BLOB_READ_WRITE_TOKEN,
    addRandomSuffix: false,
  })

  await db.insert(auditUploads).values({
    id,
    orgId: String(org.id),
    orgLogin: org.login,
    filename: safeName,
    contentType,
    byteSize: String(bytes.length),
    blobUrl: blob.url,
    blobPathname: blob.pathname,
    uploadedBy: session?.user?.sub || identity.userId,
    status: 'pending',
  })

  return Response.json({
    id,
    org_id: String(org.id),
    org_login: org.login,
    filename: safeName,
    bytes: bytes.length,
  })
}
