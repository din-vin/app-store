'use server'

import { randomBytes } from 'node:crypto'
import { headers } from 'next/headers'
import { db } from '@/lib/db'
import { manifestStates } from '@/lib/db/schema'
import { baseUrlFromHeaders } from '@/lib/base-url'
import { canManageOwner, getGithubIdentity } from '@/lib/github-identity'
import { PRESETS, mergePresetPermissions } from '@/lib/presets'

export type CreateAppState = { error?: string; post?: { action: string; manifest: string } }

const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,33}$/

export async function startAppCreation(_prev: CreateAppState, formData: FormData): Promise<CreateAppState> {
  const identity = await getGithubIdentity()

  const owner = String(formData.get('owner') ?? '')
  const name = String(formData.get('name') ?? '').trim()
  const presets = formData.getAll('presets').map(String)

  if (!APP_NAME.test(name)) return { error: 'Use 1-34 letters, numbers, spaces, dots, dashes, or underscores.' }
  if (presets.length === 0 || presets.some((id) => !PRESETS.some((p) => p.id === id))) {
    return { error: 'Choose at least one permission preset.' }
  }
  if (!canManageOwner(identity, owner)) return { error: 'You must be an admin of the selected owner.' }

  const baseUrl = baseUrlFromHeaders(await headers())
  if (!baseUrl) return { error: 'Unable to determine this service URL.' }

  const isUser = owner.toLowerCase() === identity.login.toLowerCase()
  const state = randomBytes(24).toString('base64url')
  await db.insert(manifestStates).values({
    state,
    userId: identity.userId,
    ownerLogin: owner,
    ownerType: isUser ? 'User' : 'Organization',
    presets,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  })

  const manifest = {
    name,
    url: baseUrl,
    public: false,
    redirect_url: `${baseUrl}/api/setup/callback`,
    setup_url: `${baseUrl}/setup/installed`,
    setup_on_update: true,
    hook_attributes: { url: `${baseUrl}/api/setup/webhook`, active: false },
    default_permissions: mergePresetPermissions(presets),
    default_events: [],
  }

  const action = isUser
    ? `https://github.com/settings/apps/new?state=${state}`
    : `https://github.com/organizations/${encodeURIComponent(owner)}/settings/apps/new?state=${state}`

  return { post: { action, manifest: JSON.stringify(manifest) } }
}
