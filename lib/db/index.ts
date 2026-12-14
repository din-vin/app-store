import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })

let installationsColumn: Promise<void> | undefined

/** Adds the workflow-rule installations column. Existing rows stay null, which means the calling account. */
export function ensureInstallationsColumn(): Promise<void> {
  installationsColumn ??= pool
    .query('ALTER TABLE workflow_rules ADD COLUMN IF NOT EXISTS installations jsonb')
    .then(() => undefined)
    .catch((error: unknown) => {
      installationsColumn = undefined
      throw error
    })
  return installationsColumn
}
