// ------------------------------------------------------------
// Keyword matching shared by the automation and flow engines.
//
//   exact    — the whole message is the keyword
//   contains — the keyword appears anywhere in the message
//   fuzzy    — like contains, but tolerates typos ("shedule" → "schedule")
// ------------------------------------------------------------

export const KEYWORD_MATCH_TYPES = ['contains', 'exact', 'fuzzy'] as const
export type KeywordMatchType = (typeof KEYWORD_MATCH_TYPES)[number]

export interface KeywordRule {
  keywords?: string[]
  match_type?: KeywordMatchType
  case_sensitive?: boolean
}

/** Long pastes can't be typos of a keyword; bounds the fuzzy scan. */
const FUZZY_MAX_WORDS = 200

export function matchesKeywords(text: string, rule: KeywordRule): boolean {
  if (!text || !Array.isArray(rule.keywords)) return false
  const fold = (s: string) => (rule.case_sensitive ? s : s.toLowerCase())
  const message = fold(text)

  return rule.keywords.some((raw) => {
    // A blank keyword would "contain"-match every message.
    if (typeof raw !== 'string' || !raw.trim()) return false
    const keyword = fold(raw)
    switch (rule.match_type) {
      case 'exact':
        return message.trim() === keyword.trim()
      case 'fuzzy':
        return fuzzyContains(message, keyword)
      default:
        return message.includes(keyword)
    }
  })
}

/** Typos allowed for a keyword of this length. Short words get none:
 *  one edit turns "fee" into "see". */
export function allowedTypos(length: number): number {
  if (length < 4) return 0
  if (length < 8) return 1
  return 2
}

function toWords(s: string): string[] {
  return s.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
}

function fuzzyContains(message: string, keyword: string): boolean {
  const needleWords = toWords(keyword)
  // Emoji / punctuation-only keywords have no words to compare.
  if (needleWords.length === 0) return message.includes(keyword)

  const words = toWords(message).slice(0, FUZZY_MAX_WORDS)
  const needle = needleWords.join(' ')
  const max = allowedTypos(needle.length)

  // One word either side also catches "work out" vs "workout".
  for (let size = needleWords.length - 1; size <= needleWords.length + 1; size++) {
    if (size < 1) continue
    for (let i = 0; i + size <= words.length; i++) {
      if (withinDistance(words.slice(i, i + size).join(' '), needle, max)) return true
    }
  }
  return false
}

/** True when the edit distance between `a` and `b` is at most `max`. */
export function withinDistance(a: string, b: string, max: number): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > max) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      best = Math.min(best, row[j])
    }
    if (best > max) return false
    prev = row
  }
  return prev[b.length] <= max
}
