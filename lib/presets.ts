import type { Permissions } from '@/lib/github-app'

type Level = Permissions[string]

export const LEVEL_RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 }

/** Always granted: metadata is mandatory, actions:read powers workflow discovery. */
export const BASE_PERMISSIONS: Permissions = { metadata: 'read', actions: 'read' }

export type Preset = { id: string; label: string; description: string; permissions: Permissions }

export const PRESETS: Preset[] = [
  {
    id: 'full-read-only',
    label: 'Full read-only',
    description:
      'Read every repository, organization, and account setting a GitHub App can read. Secret permissions expose names, never values.',
    permissions: {
      actions: 'read',
      actions_variables: 'read',
      administration: 'read',
      artifact_metadata: 'read',
      attestations: 'read',
      checks: 'read',
      code_quality: 'read',
      codespaces: 'read',
      codespaces_lifecycle_admin: 'read',
      codespaces_metadata: 'read',
      codespaces_secrets: 'read',
      contents: 'read',
      dependabot_secrets: 'read',
      deployments: 'read',
      discussions: 'read',
      environments: 'read',
      issues: 'read',
      merge_queues: 'read',
      packages: 'read',
      pages: 'read',
      pull_requests: 'read',
      repository_advisories: 'read',
      repository_custom_properties: 'read',
      repository_hooks: 'read',
      repository_projects: 'read',
      secret_scanning_alerts: 'read',
      secrets: 'read',
      security_events: 'read',
      single_file: 'read',
      statuses: 'read',
      vulnerability_alerts: 'read',
      custom_properties_for_organizations: 'read',
      members: 'read',
      organization_actions_variables: 'read',
      organization_administration: 'read',
      organization_announcement_banners: 'read',
      organization_api_insights: 'read',
      organization_codespaces: 'read',
      organization_codespaces_secrets: 'read',
      organization_codespaces_settings: 'read',
      organization_copilot_agent_settings: 'read',
      organization_copilot_metrics: 'read',
      organization_copilot_requests: 'read',
      organization_copilot_seat_management: 'read',
      organization_custom_org_roles: 'read',
      organization_custom_properties: 'read',
      organization_custom_roles: 'read',
      organization_dependabot_secrets: 'read',
      organization_events: 'read',
      organization_external_properties_for_repos: 'read',
      organization_hooks: 'read',
      organization_knowledge_bases: 'read',
      organization_packages: 'read',
      organization_personal_access_token_requests: 'read',
      organization_personal_access_tokens: 'read',
      organization_plan: 'read',
      organization_private_registries: 'read',
      organization_projects: 'read',
      organization_secrets: 'read',
      organization_self_hosted_runners: 'read',
      organization_user_blocking: 'read',
      team_discussions: 'read',
      blocking: 'read',
      codespaces_user_secrets: 'read',
      email_addresses: 'read',
      followers: 'read',
      git_signing_ssh_public_keys: 'read',
      git_ssh_keys: 'read',
      gpg_keys: 'read',
      interaction_limits: 'read',
      plan: 'read',
      starring: 'read',
      watching: 'read',
    },
  },
  {
    id: 'org-reader',
    label: 'Organization reader',
    description: 'Read organization members, teams, and projects.',
    permissions: { members: 'read', organization_projects: 'read' },
  },
  {
    id: 'repo-reader',
    label: 'Repository reader',
    description: 'Read code, issues, pull requests, and workflow runs.',
    permissions: { contents: 'read', issues: 'read', pull_requests: 'read' },
  },
  {
    id: 'repo-writer',
    label: 'Repository writer',
    description: 'Push code and manage issues and pull requests.',
    permissions: { contents: 'write', issues: 'write', pull_requests: 'write' },
  },
  {
    id: 'ci-reporter',
    label: 'CI reporter',
    description: 'Create check runs and commit statuses.',
    permissions: { checks: 'write', statuses: 'write' },
  },
  {
    id: 'release-publisher',
    label: 'Release publisher',
    description: 'Create tags and releases, publish packages.',
    permissions: { contents: 'write', packages: 'write' },
  },
  {
    id: 'workflow-editor',
    label: 'Workflow editor',
    description: 'Change files under .github/workflows.',
    permissions: { contents: 'write', workflows: 'write' },
  },
]

export function mergePresetPermissions(presetIds: string[]): Permissions {
  const merged: Permissions = { ...BASE_PERMISSIONS }
  for (const id of presetIds) {
    const preset = PRESETS.find((p) => p.id === id)
    if (!preset) continue
    for (const [name, level] of Object.entries(preset.permissions)) {
      if (!merged[name] || LEVEL_RANK[level] > LEVEL_RANK[merged[name]]) merged[name] = level
    }
  }
  return merged
}
