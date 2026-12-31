import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import {
  isMfaExemptPath,
  isMfaPath,
  mfaNextPath,
  mfaRequirement,
} from '@/lib/auth/mfa'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // Two-factor gate. While the team switch (accounts.mfa_required) is on,
  // a password-only session may only reach the code / setup screens.
  // Requests without a login session (API keys, webhooks, cron) have no
  // `user` and never enter this block. The database enforces the same
  // rule (migration 074); this decides what the user sees.
  const { pathname } = request.nextUrl
  if (user && !isMfaExemptPath(pathname)) {
    const { data: level } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    const aal = level?.currentLevel ?? null

    let required = false
    if (aal !== 'aal2') {
      const { data, error } = await supabase.rpc('my_mfa_required')
      if (error || typeof data !== 'boolean') {
        // Fail closed: we can't tell whether a code is needed.
        console.error(
          '[middleware] my_mfa_required failed (is migration 074 applied?):',
          error?.message
        )
        const init = {
          status: 503,
          headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '10' },
        }
        const message = 'Could not check sign-in security. Please try again.'
        return withRefreshedCookies(
          pathname.startsWith('/api/')
            ? NextResponse.json({ error: message }, init)
            : new NextResponse(message, init)
        )
      }
      required = data
    }

    const requirement = mfaRequirement({
      required,
      aal,
      // From getUser(), so fresh from the auth server.
      hasVerifiedFactor: !!user.factors?.some((f) => f.status === 'verified'),
    })

    const redirectNoStore = (path: string) => {
      const response = NextResponse.redirect(new URL(path, request.nextUrl))
      response.headers.set('Cache-Control', 'private, no-store')
      return withRefreshedCookies(response)
    }

    if (requirement === 'ok') {
      if (isMfaPath(pathname)) {
        return redirectNoStore(mfaNextPath(request.nextUrl.searchParams.get('next')))
      }
    } else {
      if (pathname.startsWith('/api/')) {
        return withRefreshedCookies(
          NextResponse.json(
            { error: 'Two-factor authentication required', code: 'mfa_required' },
            { status: 403 }
          )
        )
      }
      const step = requirement === 'verify' ? '/mfa' : '/mfa/setup'
      if (pathname !== step) {
        const invite = request.nextUrl.searchParams.get('invite')
        let next: string
        if (isMfaPath(pathname)) {
          next = mfaNextPath(request.nextUrl.searchParams.get('next'))
        } else if (['/login', '/signup', '/forgot-password'].includes(pathname)) {
          next = invite ? `/join/${encodeURIComponent(invite)}` : '/dashboard'
        } else {
          next = mfaNextPath(pathname + request.nextUrl.search)
        }
        return redirectNoStore(`${step}?next=${encodeURIComponent(next)}`)
      }
      return supabaseResponse
    }
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  const protectedPaths = ['/dashboard', '/inbox', '/contacts', '/pipelines', '/broadcasts', '/automations', '/reply-materials', '/routing', '/default-actions', '/flows', '/agents', '/sequences', '/whatsapp-flows', '/comment-automations', '/settings', '/tickets', '/calls', '/mfa']
  if (!user && protectedPaths.some(path => request.nextUrl.pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  if (!user && request.nextUrl.pathname.startsWith('/api/whatsapp/') &&
      !request.nextUrl.pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
