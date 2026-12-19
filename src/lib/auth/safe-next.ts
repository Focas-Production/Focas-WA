/**
 * Sanitise a post-auth `next` redirect target so a crafted email link
 * can't bounce the user to another site (open redirect). Only
 * same-origin absolute paths are allowed; anything else falls back.
 */
export function safeNextPath(next: string | null | undefined, fallback = '/dashboard'): string {
  if (!next) return fallback;
  // Must be a single-slash absolute path: rejects "https://x", "//x",
  // "/\\x" (browsers treat backslash as slash), and control chars.
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {
    return fallback;
  }
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  return next;
}
