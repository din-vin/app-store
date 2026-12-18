import { boolean, pgTable, text, timestamp, jsonb, serial, uniqueIndex } from 'drizzle-orm/pg-core'
import type { Permissions } from '@/lib/github-app'

// User IDs in these tables are Auth0 `sub` values (e.g. `github|123`).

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

/** Org audit / security log uploads waiting for a DFIR indexer workflow. */
export const auditUploads = pgTable('audit_uploads', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  orgLogin: text('org_login').notNull(),
  filename: text('filename').notNull(),
  contentType: text('content_type').notNull(),
  byteSize: text('byte_size').notNull(),
  blobUrl: text('blob_url').notNull(),
  blobPathname: text('blob_pathname').notNull(),
  uploadedBy: text('uploaded_by').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  consumedAt: timestamp('consumed_at'),
})

/** job_workflow_ref -> token grant, per app. `repositories` is ["*"] or repository names. */
export const workflowRules = pgTable(
  'workflow_rules',
  {
    id: serial('id').primaryKey(),
    appId: text('app_id').notNull(),
    jobWorkflowRef: text('job_workflow_ref').notNull(),
    repositoryIds: jsonb('repository_ids').$type<string[]>().notNull().default([]),
    repositories: jsonb('repositories').$type<string[]>().notNull(),
    permissions: jsonb('permissions').$type<Permissions>().notNull(),
    /** When true, the installation token is not limited to `permissions`. */
    allPermissions: boolean('all_permissions').notNull().default(false),
    /** `"own"`, `"*"`, or account-login globs. Null means the calling account only. */
    installations: jsonb('installations').$type<'own' | '*' | string[]>(),
    /** `"owner"`, `"*"`, or `owner/repo` globs for the repositories that may run the workflow. Null means `owner`. */
    callers: jsonb('callers').$type<'owner' | '*' | string[]>(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workflow_rules_app_ref').on(t.appId, t.jobWorkflowRef)],
)
