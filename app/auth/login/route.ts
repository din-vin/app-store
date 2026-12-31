import { NextResponse, type NextRequest } from 'next/server'
import { getAuth, GITHUB_PROVIDER } from '@/lib/auth'

export const dynamic = 'force-dynamic'

/** Starts GitHub sign-in through Vercel Connect. */
export async function GET(request: NextRequest) {
  try {
    const { headers, response } = await getAuth().api.signInSocial({
      body: { provider: GITHUB_PROVIDER, callbackURL: '/apps', errorCallbackURL: '/sign-in', disableRedirect: true },
      headers: request.headers,
      returnHeaders: true,
    })
    if (!response.url) throw new Error('Better Auth returned no sign-in URL')
    const redirect = NextResponse.redirect(response.url)
    for (const cookie of headers.getSetCookie()) redirect.headers.append('set-cookie', cookie)
    return redirect
  } catch (error) {
    console.error('[auth] unable to start GitHub sign-in', error)
    return NextResponse.redirect(new URL('/sign-in?error=start', request.url))
  }
}
