import { NextResponse, type NextRequest } from 'next/server'
import { getAuth } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const { headers } = await getAuth().api.signOut({ headers: request.headers, returnHeaders: true })
  const redirect = NextResponse.redirect(new URL('/', request.url))
  for (const cookie of headers.getSetCookie()) redirect.headers.append('set-cookie', cookie)
  return redirect
}
