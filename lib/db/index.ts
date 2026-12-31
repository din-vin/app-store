import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })

let schemaReady: Promise<void> | undefined

/** Adds columns introduced after the tables. Every query on `github_apps` or `workflow_rules` needs it first. */
export function ensureSchema(): Promise<void> {
  schemaReady ??= pool
    .query(
      `ALTER TABLE workflow_rules
         ADD COLUMN IF NOT EXISTS installations jsonb,
         ADD COLUMN IF NOT EXISTS callers jsonb,
         ADD COLUMN IF NOT EXISTS all_permissions boolean NOT NULL DEFAULT false,
         ADD COLUMN IF NOT EXISTS repository_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
       ALTER TABLE github_apps ADD COLUMN IF NOT EXISTS kms_issuer_id text`,
    )
    .then(() => undefined)
    .catch((error: unknown) => {
      schemaReady = undefined
      throw error
    })
  return schemaReady
}
