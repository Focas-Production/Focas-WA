import { safeNextPath } from './safe-next';

export type MfaRequirement = 'ok' | 'verify' | 'setup';

/**
 * The two-factor rule for a signed-in session. The database applies the
 * same rule in `mfa_ok()` (migration 074); this copy only decides which
 * screen to show.
 */
export function mfaRequirement({
  required,
  aal,
  hasVerifiedFactor,
}: {
  /** The team switch, accounts.mfa_required. */
  required: boolean;
  /** Supabase assurance level: 'aal2' once a code has been entered. */
  aal: string | null | undefined;
  hasVerifiedFactor: boolean;
}): MfaRequirement {
  if (!required || aal === 'aal2') return 'ok';
  return hasVerifiedFactor ? 'verify' : 'setup';
}

/** Where to go once the code step is done; never back to the step itself. */
export function mfaNextPath(next: string | null | undefined): string {
  const path = safeNextPath(next);
  return isMfaPath(path.split(/[?#]/)[0]) ? '/dashboard' : path;
}

export function isMfaPath(pathname: string): boolean {
  return pathname === '/mfa' || pathname.startsWith('/mfa/');
}

const EXEMPT_PATHS = ['/auth/callback', '/privacy', '/data-deletion'];

/** Paths a password-only session may open while a code is outstanding. */
export function isMfaExemptPath(pathname: string): boolean {
  return EXEMPT_PATHS.includes(pathname);
}
