import { startAuthorization } from '@vercel/connect'
import { NextResponse, type NextRequest } from 'next/server'
import { getAuth, GITHUB_CONNECTOR, GITHUB_PROVIDER } from '@/lib/auth'
import { getGithubUser, githubTokenParams } from '@/lib/github-identity'

export const dynamic = 'force-dynamic'

/** Better Auth's other endpoints are not used, so they are not served. */
export async function GET(request: NextRequest) {
  switch (new URL(request.url).pathname) {
    case '/api/auth/login':
      return login(request)
    case '/api/auth/authorize':
      return authorize(request)
    case '/api/auth/logout':
      return logout(request)
    case `/api/auth/callback/${GITHUB_PROVIDER}`:
    case `/api/auth/oauth2/callback/${GITHUB_PROVIDER}`:
      return getAuth().handler(request)
    default:
      return new Response(null, { status: 404 })
  }
}

function redirectWithCookies(location: string | URL, headers: Headers) {
  const redirect = NextResponse.redirect(location)
  for (const cookie of headers.getSetCookie()) redirect.headers.append('set-cookie', cookie)
  return redirect
}

/** Step 1: who is this? Vercel Connect signs the person in with GitHub, but gives no GitHub token for that. */
async function login(request: NextRequest) {
  try {
    const { headers, response } = await getAuth().api.signInSocial({
      body: {
        provider: GITHUB_PROVIDER,
        callbackURL: '/api/auth/authorize',
        errorCallbackURL: '/sign-in',
        disableRedirect: true,
      },
      headers: request.headers,
      returnHeaders: true,
    })
    if (!response.url) throw new Error('Better Auth returned no sign-in URL')
    return redirectWithCookies(response.url, headers)
  } catch (error) {
    console.error('[auth] unable to start GitHub sign-in', error)
    return NextResponse.redirect(new URL('/sign-in?error=start', request.url))
  }
}

/**
 * Step 2: let this service read that person's organizations. Skipped while Vercel Connect still holds their approval.
 * The link could be sent to someone else, so `getGithubUser` refuses a token of any other GitHub account.
 */
async function authorize(request: NextRequest) {
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return NextResponse.redirect(new URL('/sign-in', request.url))
  const subject = session.user.connectSubject
  const apps = new URL('/apps', request.url)
  try {
    if (await getGithubUser(subject)) return NextResponse.redirect(apps)
    const { url } = await startAuthorization(GITHUB_CONNECTOR, githubTokenParams(subject), {
      callbackUrl: apps.href,
      expiresInMs: 15 * 60 * 1000,
    })
    return NextResponse.redirect(url)
  } catch (error) {
    console.error('[auth] unable to ask for GitHub access', error)
    return NextResponse.redirect(new URL('/sign-in?error=start', request.url))
  }
}

async function logout(request: NextRequest) {
  const { headers } = await getAuth().api.signOut({ headers: request.headers, returnHeaders: true })
  return redirectWithCookies(new URL('/', request.url), headers)
}
