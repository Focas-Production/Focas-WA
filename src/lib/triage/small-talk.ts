// Greetings / thanks / "ok" / emoji-only messages never become tickets
// (the AI is told to return "none" for them), so we skip the AI call for
// them entirely — a cost saver, not a behaviour change.
//
// Deliberately strict: the WHOLE message must be made of these words
// (plus sir/mam-style honorifics, punctuation and emoji). Anything else —
// "no", "yes", "done", "not ok", "ok but my payment failed" — still goes
// to the AI, because those can carry real intent.

/** Each pattern must match a whole word (after lower-casing and collapsing
 *  stretched letters like "hiiii" / "okkkk"). */
const SMALL_TALK_WORDS: RegExp[] = [
  // greetings
  /^h+i+$/, /^h+e+l+o+$/, /^hlo+$/, /^he+y+$/, /^ha+i+$/, /^hy+$/,
  /^good$/, /^morning$/, /^afternoon$/, /^evening$/, /^night$/, /^gm$/, /^gn$/,
  /^vanakkam$/, /^namaste$/, /^namaskaram$/,
  // ok / acknowledgement
  /^o+k+$/, /^o+k+a+y*$/, /^okey$/, /^okie+s?$/, /^k+$/, /^noted$/, /^fine$/, /^alright$/,
  /^sure$/, /^great$/, /^nice$/, /^cool$/, /^welcome$/,
  // thanks
  /^thanks*$/, /^thank$/, /^thanku$/, /^thankyou$/, /^thanx$/, /^thnx$/, /^thnks$/,
  /^tq+$/, /^ty$/, /^thx$/, /^nandri$/, /^dhanyavad$/, /^shukriya$/,
  /^you$/, /^u$/, /^so$/, /^very$/, /^much$/, /^a$/, /^lot$/, /^all$/,
  // honorifics students add ("ok sir", "thank you mam")
  /^sir$/, /^mam$/, /^maam$/, /^madam$/, /^mem$/, /^anna$/, /^akka$/, /^bro$/, /^team$/,
]

const MAX_WORDS = 8

/** Strip emoji (incl. skin tones / ZWJ sequences), punctuation, symbols. */
function stripNonWords(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Component}‍️]/gu, ' ')
    .replace(/[\p{P}\p{S}]/gu, ' ')
}

/** True when the message is only a greeting / thanks / ok / emoji. */
export function isSmallTalk(text: string | null | undefined): boolean {
  if (!text) return false
  const raw = text.trim()
  if (!raw || raw.length > 80) return false
  // Digits always mean something ("2nd", amounts, dates) → let the AI see it.
  if (/\d/.test(raw)) return false

  const words = stripNonWords(raw).toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    // Emoji-only ("👍", "🙏🙏") counts; bare punctuation ("?", "...") does
    // not — a lone "?" can mean "please reply", so the AI decides.
    return /\p{Extended_Pictographic}/u.test(raw)
  }
  if (words.length > MAX_WORDS) return false
  return words.every((w) => {
    const squeezed = w.replace(/(.)\1{2,}/g, '$1$1') // "okkkk" → "okk"
    return SMALL_TALK_WORDS.some((re) => re.test(squeezed))
  })
}
