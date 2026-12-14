import { pgTable, text, timestamp, boolean, jsonb, serial, uniqueIndex } from 'drizzle-orm/pg-core'
import type { Permissions } from '@/lib/gh-proxy/config'

// --- Better Auth required tables (camelCase columns are Better Auth defaults) ---

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt'),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt').notNull(),
  createdAt: timestamp('createdAt').defaultNow(),
  updatedAt: timestamp('updatedAt').defaultNow(),
})

// --- App tables ---

/** GitHub Apps created through the manifest flow. Secrets are AES-256-GCM encrypted. */
export const githubApps = pgTable('github_apps', {
  appId: text('app_id').primaryKey(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  ownerLogin: text('owner_login').notNull(),
  ownerType: text('owner_type').notNull(),
  htmlUrl: text('html_url').notNull(),
  clientId: text('client_id').notNull(),
  clientSecretEnc: text('client_secret_enc').notNull(),
  webhookSecretEnc: text('webhook_secret_enc'),
  privateKeyEnc: text('private_key_enc').notNull(),
  permissions: jsonb('permissions').$type<Permissions>().notNull(),
  presets: jsonb('presets').$type<string[]>().notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

/** One-time CSRF state for an in-flight manifest creation. */
export const manifestStates = pgTable('manifest_states', {
  state: text('state').primaryKey(),
  userId: text('user_id').notNull(),
  ownerLogin: text('owner_login').notNull(),
  ownerType: text('owner_type').notNull(),
  presets: jsonb('presets').$type<string[]>().notNull(),
  expiresAt: timestamp('expires_at').notNull(),
})

/** job_workflow_ref -> token grant, per app. `repositories` is ["*"] or repository names. */
export const workflowRules = pgTable(
  'workflow_rules',
  {
    id: serial('id').primaryKey(),
    appId: text('app_id').notNull(),
    jobWorkflowRef: text('job_workflow_ref').notNull(),
    repositories: jsonb('repositories').$type<string[]>().notNull(),
    permissions: jsonb('permissions').$type<Permissions>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workflow_rules_app_ref').on(t.appId, t.jobWorkflowRef)],
)
