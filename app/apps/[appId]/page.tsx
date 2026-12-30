import { Suspense } from 'react'
import Link from 'next/link'
import { eq } from 'drizzle-orm'
import { db, ensureSchema } from '@/lib/db'
import { workflowRules } from '@/lib/db/schema'
import { requireManagedApp } from '@/lib/github-identity'
import { PermissionBadges } from '@/components/permission-badges'
import { RuleForm } from '@/components/rule-form'
import { WorkflowSuggestions } from '@/components/workflow-suggestions'
import { Button } from '@/components/ui/button'
import { ConfigError, repoRules, toWorkflowRule } from '@/lib/github-app'
import { rulesFilePath, rulesFileUrl, rulesRepo, toRulesFile } from '@/lib/rules-repo'
import { kmsEnabled } from '@/lib/vercel-kms'
import { MoveKeyForm } from '@/components/move-key-form'
import { deleteRule, moveKeyToKms, saveRule } from './actions'

export default async function AppConfigPage({
  params,
  searchParams,
}: {
  params: Promise<{ appId: string }>
  searchParams: Promise<{ ref?: string; repo?: string; installed?: string }>
}) {
  const [{ appId }, query] = await Promise.all([params, searchParams])
  const { app } = await requireManagedApp(appId)
  await ensureSchema()
  let repo: ReturnType<typeof rulesRepo>
  let fileRules: Awaited<ReturnType<typeof repoRules>>
  let fileError: string | undefined
  try {
    repo = rulesRepo(process.env)
    fileRules = await repoRules(app, process.env)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    fileError = error.message
  }
  const inRepo = Boolean(fileRules || fileError)
  const storedRules = await db
    .select()
    .from(workflowRules)
    .where(eq(workflowRules.appId, appId))
    .orderBy(workflowRules.jobWorkflowRef)
  const rules = inRepo
    ? (fileRules ?? []).map((rule) => ({
        ...rule,
        id: rule.jobWorkflowRef,
        repositories: rule.repositories === '*' ? ['*'] : rule.repositories,
        permissions: rule.permissions === '*' ? {} : rule.permissions,
        allPermissions: rule.permissions === '*',
      }))
    : storedRules

  const editing = query.ref ? rules.find((r) => r.jobWorkflowRef === query.ref) : undefined
  const installationMode =
    editing?.installations === '*' ? 'all' : Array.isArray(editing?.installations) ? 'patterns' : 'own'
  const callerMode = editing?.callers === '*' ? 'all' : Array.isArray(editing?.callers) ? 'patterns' : 'owner'
  const defaults = {
    ref: query.ref ?? '',
    repositoryIds: editing?.repositoryIds.join(', ') ?? '',
    repositories: editing ? editing.repositories.join(', ') : (query.repo ?? ''),
    permissions: editing?.permissions ?? {},
    allPermissions: editing?.allPermissions ?? false,
    installationMode,
    installationPatterns: Array.isArray(editing?.installations) ? editing.installations.join(', ') : '',
    callerMode,
    callerPatterns: Array.isArray(editing?.callers) ? editing.callers.join(', ') : '',
  } as const

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-10 px-6 py-12">
      <header className="flex flex-col gap-3">
        <Link href="/apps" className="text-sm text-muted-foreground hover:text-foreground">
          &larr; All apps
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{app.name}</h1>
            <p className="font-mono text-xs text-muted-foreground">
              {app.ownerLogin} &middot; app {app.appId} &middot; app_id {app.appId}
            </p>
          </div>
          <div className="flex gap-4 text-sm">
            <a href={`${app.htmlUrl}/installations/new`} className="underline">
              Install / repositories
            </a>
            <a href={app.htmlUrl} className="underline">
              View on GitHub
            </a>
          </div>
        </div>
        {query.installed && (
          <p role="status" className="rounded-md border border-border p-3 text-sm">
            Installed. Now choose which workflows can request tokens from this app.
          </p>
        )}
        <PermissionBadges permissions={app.permissions} />
        <p className="text-sm text-muted-foreground">
          Private key: {app.kmsIssuerId ? 'in Vercel KMS' : 'encrypted in the database'}
        </p>
        {!app.kmsIssuerId && kmsEnabled() && <MoveKeyForm action={moveKeyToKms.bind(null, appId)} />}
      </header>

      <section className="flex flex-col gap-3" aria-labelledby="rules-heading">
        <h2 id="rules-heading" className="text-lg font-semibold">
          Allowed workflows
        </h2>
        {repo && inRepo && (
          <p className="text-sm text-muted-foreground">
            These rules come from{' '}
            <a href={rulesFileUrl(repo, appId)} className="underline">
              {repo.repository}/{rulesFilePath(appId)}
            </a>
            . Change them there. A change takes up to a minute to apply.
          </p>
        )}
        {fileError && (
          <p role="alert" className="rounded-md border border-border p-3 text-sm text-destructive">
            Every request is denied until this is fixed: {fileError}
          </p>
        )}
        {rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No workflows yet. Every OIDC request is denied until you add one.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {rules.map((rule) => (
              <li key={rule.id} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <span className="min-w-0 break-all font-mono text-xs">{rule.jobWorkflowRef}</span>
                  {!inRepo && (
                    <div className="flex items-center gap-3">
                      <Link href={`?ref=${encodeURIComponent(rule.jobWorkflowRef)}#rule`} className="text-sm underline">
                        Edit
                      </Link>
                      <form action={deleteRule.bind(null, appId)}>
                        <input type="hidden" name="id" value={rule.id} />
                        <Button type="submit" variant="ghost" size="sm" className="text-destructive">
                          Remove
                        </Button>
                      </form>
                    </div>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Repository IDs:{' '}
                  <span className="font-mono">{rule.repositoryIds.join(', ') || 'none — edit to allow callers'}</span>
                  {' · '}
                  Repositories:{' '}
                  <span className="font-mono">
                    {rule.repositories.includes('*') ? 'all installed' : rule.repositories.join(', ')}
                  </span>
                  {' · '}
                  Installations:{' '}
                  <span className="font-mono">
                    {rule.installations === '*'
                      ? 'all'
                      : Array.isArray(rule.installations)
                        ? rule.installations.join(', ')
                        : 'calling account'}
                  </span>
                  {' · '}
                  Callers:{' '}
                  <span className="font-mono">
                    {rule.callers === '*'
                      ? 'any repository'
                      : Array.isArray(rule.callers)
                        ? rule.callers.join(', ')
                        : 'workflow owner'}
                  </span>
                </p>
                {rule.allPermissions ? (
                  <p className="text-xs text-muted-foreground">Permissions: every permission the installation has</p>
                ) : (
                  <PermissionBadges permissions={rule.permissions} />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {repo && !inRepo && (
        <details className="flex flex-col gap-3 text-sm">
          <summary className="cursor-pointer font-medium">Move these rules to {repo.repository}</summary>
          <p className="py-2 text-muted-foreground">
            Commit this as <span className="font-mono">{rulesFilePath(appId)}</span>. From then on the file replaces the
            rules on this page.
          </p>
          <pre className="overflow-x-auto rounded-lg border border-border p-3 font-mono text-xs">
            {toRulesFile(app, storedRules.map(toWorkflowRule))}
          </pre>
        </details>
      )}

      {!inRepo && (
        <>
          <section id="rule" className="flex scroll-mt-6 flex-col gap-4" aria-labelledby="rule-heading">
            <h2 id="rule-heading" className="text-lg font-semibold">
              {editing ? 'Edit workflow' : 'Add workflow'}
            </h2>
            <RuleForm
              key={`${defaults.ref}|${defaults.repositoryIds}|${defaults.repositories}|${defaults.installationMode}|${defaults.installationPatterns}|${defaults.callerMode}|${defaults.callerPatterns}|${defaults.allPermissions}`}
              action={saveRule.bind(null, appId)}
              appPermissions={app.permissions}
              defaults={defaults}
            />
          </section>

          <section className="flex flex-col gap-3" aria-labelledby="suggest-heading">
            <div className="flex flex-col gap-1">
              <h2 id="suggest-heading" className="text-lg font-semibold">
                Suggested workflows
              </h2>
              <p className="text-sm text-muted-foreground">Found in repositories this app is installed on.</p>
            </div>
            <Suspense fallback={<p className="text-sm text-muted-foreground">Scanning repositories...</p>}>
              <WorkflowSuggestions app={app} configuredRefs={rules.map((r) => r.jobWorkflowRef)} />
            </Suspense>
          </section>
        </>
      )}
    </main>
  )
}
