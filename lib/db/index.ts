import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })

let installationsColumn: Promise<void> | undefined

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
