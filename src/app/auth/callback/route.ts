import { NextResponse, type NextRequest } from 'next/server'
import type { EmailOtpType } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { safeNextPath } from '@/lib/auth/safe-next'

/**
 * Landing point for Supabase auth email links (email change, password
 * recovery). Supabase verifies the link on its side, then redirects
 * here with either:
 *   - `?code=…` (PKCE flow) → exchange it for a session, or
 *   - `?token_hash=…&type=…` (custom email templates) → verify it.
 * Then send the user on to the sanitised `next` path.
 *
 * Note for email change: the address is updated by Supabase when the
 * link is clicked, even if the exchange here fails (e.g. the link was
 * opened in another browser that lacks the PKCE verifier cookie). So a
 * failed exchange still forwards to `next`; the middleware sends a
 * signed-out visitor to /login.
 */

function baseUrl(request: NextRequest): string {
  // Behind Docker / a reverse proxy, request.url can carry the internal
  // host (0.0.0.0:3000). Prefer the configured public origin.
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  return site || request.nextUrl.origin
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const next = safeNextPath(params.get('next'), '/dashboard')
  const code = params.get('code')
  const tokenHash = params.get('token_hash')
  const type = params.get('type') as EmailOtpType | null

  const target = new URL(next, baseUrl(request))
  const supabase = await createClient()

  let failed = false
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    failed = !!error
    if (error) console.warn('[auth/callback] code exchange failed:', error.message)
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    failed = !!error
    if (error) console.warn('[auth/callback] verifyOtp failed:', error.message)
  }

  // Supabase reports link errors (expired / already used) as query
  // params on the redirect; surface either case to the landing page.
  if (failed || params.get('error')) {
    target.searchParams.set('auth_error', params.get('error_description') || 'link_invalid')
  }

  return NextResponse.redirect(target)
}
