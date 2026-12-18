import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })

let installationsColumn: Promise<void> | undefined
let auditUploadsTable: Promise<void> | undefined

/** Adds workflow-rule columns introduced after the table. */
export function ensureInstallationsColumn(): Promise<void> {
  installationsColumn ??= pool
    .query(
      `ALTER TABLE workflow_rules
         ADD COLUMN IF NOT EXISTS installations jsonb,
         ADD COLUMN IF NOT EXISTS callers jsonb,
         ADD COLUMN IF NOT EXISTS all_permissions boolean NOT NULL DEFAULT false,
         ADD COLUMN IF NOT EXISTS repository_ids jsonb NOT NULL DEFAULT '[]'::jsonb`,
    )
    .then(() => undefined)
    .catch((error: unknown) => {
      installationsColumn = undefined
      throw error
    })
  return installationsColumn
}

/** Creates the audit upload table when missing. */
export function ensureAuditUploadsTable(): Promise<void> {
  auditUploadsTable ??= pool
    .query(
      `CREATE TABLE IF NOT EXISTS audit_uploads (
         id text PRIMARY KEY,
         org_id text NOT NULL,
         org_login text NOT NULL,
         filename text NOT NULL,
         content_type text NOT NULL,
         byte_size text NOT NULL,
         blob_url text NOT NULL,
         blob_pathname text NOT NULL,
         uploaded_by text NOT NULL,
         status text NOT NULL DEFAULT 'pending',
         created_at timestamptz NOT NULL DEFAULT now(),
         consumed_at timestamptz
       )`,
    )
    .then(() => undefined)
    .catch((error: unknown) => {
      auditUploadsTable = undefined
      throw error
    })
  return auditUploadsTable
}
