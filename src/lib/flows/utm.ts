/**
 * Where a customer came from, for the "Collect UTM" step: the ad they
 * tapped (Meta sends its details with the first message) and utm_ values in
 * a link or in the prefilled text of a wa.me link.
 */

export const UTM_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
] as const
export const AD_KEYS = ['ad_id', 'ad_headline', 'ad_url', 'ctwa_clid'] as const

const MAX_LENGTH = 300

/** `utm_source=google` pairs anywhere in a text or web address. */
export function parseUtm(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [, key, raw] of text.matchAll(/\b(utm_[a-z]+)\s*[=:]\s*([^\s&#]+)/gi)) {
    const name = key.toLowerCase()
    if (!(UTM_KEYS as readonly string[]).includes(name) || out[name]) continue
    let value = raw.replace(/\+/g, ' ')
    try {
      value = decodeURIComponent(value)
    } catch {
      // Not encoded: a plain "%" in the value.
    }
    out[name] = value.slice(0, MAX_LENGTH)
  }
  return out
}

/** Every value found. What the customer's own message says wins over the ad. */
export function collectUtm(
  messages: string[],
  referral: Record<string, unknown> | null,
): Record<string, string> {
  const ref = (key: string) =>
    typeof referral?.[key] === 'string' ? (referral[key] as string).slice(0, MAX_LENGTH) : ''
  const ad = {
    ad_id: ref('source_id'),
    ad_headline: ref('headline'),
    ad_url: ref('source_url'),
    ctwa_clid: ref('ctwa_clid'),
  }
  const found = Object.assign(
    {},
    parseUtm(typeof referral?.source_url === 'string' ? referral.source_url : ''),
    Object.fromEntries(Object.entries(ad).filter(([, v]) => v)),
    // Oldest first, so the latest message has the last word.
    ...messages.map(parseUtm),
  ) as Record<string, string>
  return found
}
