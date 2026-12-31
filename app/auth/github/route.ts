import { NextResponse, type NextRequest } from 'next/server'
import { getSession } from '@/lib/github-identity'
import { startGithubAuthorization } from '@/lib/github-user-token'

export const dynamic = 'force-dynamic'

/** Sends a signed-in person to allow GitHub API access, when Connect holds no token for them yet. */
export async function GET(request: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.redirect(new URL('/sign-in', request.url))
  try {
    return NextResponse.redirect(
      await startGithubAuthorization(session.user.connectSubject, new URL('/apps', request.url).href),
    )
  } catch (error) {
    console.error('[auth] unable to start GitHub authorization', error)
    return NextResponse.redirect(new URL('/sign-in?error=start', request.url))
  }
}
