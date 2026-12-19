// Numbers whose messages never create or update a ticket — the owner,
// admins, staff phones. Their chats still work normally in the inbox;
// only ticket triage skips them.
//
// Configured in .env.local (server-only, read at runtime — restart the
// container after changing it, no rebuild needed):
//
//   TRIAGE_IGNORE_PHONES=+91 98400 12345, 9876543210, 919123456789
//
// Separators: comma, semicolon, space-free newline. Any formatting
// (+, spaces, dashes, brackets) is ignored.

/** Shortest number we accept, so a typo like "91" can't match everyone. */
const MIN_DIGITS = 10

function onlyDigits(s: string): string {
  return s.replace(/\D/g, '')
}

/** Parse the env value into digit-only numbers (invalid entries dropped). */
export function parseIgnorePhones(raw: string | undefined | null): string[] {
  if (!raw) return []
  return raw
    .split(/[,;\n]/)
    .map(onlyDigits)
    .filter((d) => d.length >= MIN_DIGITS)
}

/**
 * True when `phone` is one of `ignored`. Exact digit match, or a
 * national number without country code ("9840220690") matching the
 * full international one ("919840220690") — compared on the last 10
 * digits only when one side is exactly that national number, so two
 * different full numbers never collide.
 */
export function isIgnoredPhone(phone: string | null | undefined, ignored: string[]): boolean {
  const p = onlyDigits(phone ?? '')
  if (p.length < MIN_DIGITS || ignored.length === 0) return false
  return ignored.some((i) => {
    if (i === p) return true
    const [short, long] = i.length <= p.length ? [i, p] : [p, i]
    return short.length === MIN_DIGITS && long.endsWith(short)
  })
}

/** Reads TRIAGE_IGNORE_PHONES on each call so tests / env changes apply. */
export function isIgnoredByEnv(phone: string | null | undefined): boolean {
  return isIgnoredPhone(phone, parseIgnorePhones(process.env.TRIAGE_IGNORE_PHONES))
}
