import { NextResponse, type NextRequest } from 'next/server'
import { auth } from '@/lib/auth'

export async function GET(request: NextRequest) {
  const failure = new URL('/sign-in?error=start', request.url)

  try {
    const result = await auth.api.signInSocial({
      body: { provider: 'github', callbackURL: '/apps' },
      headers: request.headers,
      asResponse: true,
    })
    if (!result.ok) {
      console.error('[sign-in] signInSocial failed', result.status, await result.text())
      return NextResponse.redirect(failure)
    }

    const { url } = (await result.json()) as { url?: string }
    if (!url) return NextResponse.redirect(failure)

    const response = NextResponse.redirect(url)
    // Carry over the OAuth state cookie Better Auth set for the callback check.
    for (const cookie of result.headers.getSetCookie()) {
      response.headers.append('set-cookie', cookie)
    }
    return response
  } catch (error) {
    console.error('[sign-in] signInSocial threw', error)
    return NextResponse.redirect(failure)
  }
}
