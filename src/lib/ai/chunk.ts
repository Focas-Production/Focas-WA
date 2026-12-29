// ============================================================
// Knowledge-base chunking.
//
// Splits a pasted document into retrieval-sized pieces. Paragraph-aware
// (FAQ/policy docs are naturally paragraph-delimited, and each Q&A stays
// intact), greedily packed up to `maxChars`, with oversized paragraphs
// hard-split as a fallback. Pure + deterministic so it's trivially
// testable and produces stable chunk boundaries across re-ingests.
// ============================================================

const DEFAULT_MAX_CHARS = 1200

export function chunkText(
  content: string,
  opts: { maxChars?: number } = {},
): string[] {
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS
  const text = content.replace(/\r\n/g, '\n').trim()
  if (!text) return []

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let current = ''

  const flush = () => {
    const trimmed = current.trim()
    if (trimmed) chunks.push(trimmed)
    current = ''
  }

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      // Paragraph alone exceeds the budget (common in PDFs and webpages)
      // — flush what we have, then split it, at a line or sentence end or
      // a space when there is one in the second half of the window.
      flush()
      let rest = para
      while (rest.length > maxChars) {
        const cut = splitPoint(rest, maxChars)
        chunks.push(rest.slice(0, cut).trim())
        rest = rest.slice(cut).trimStart()
      }
      if (rest) chunks.push(rest)
      continue
    }
    // +2 accounts for the "\n\n" joiner we add between paragraphs.
    if (current && current.length + 2 + para.length > maxChars) flush()
    current = current ? `${current}\n\n${para}` : para
  }
  flush()

  return chunks
}

function splitPoint(text: string, max: number): number {
  const window = text.slice(0, max)
  for (const mark of ['\n', '. ', '? ', '! ', '। ', ' ']) {
    const at = window.lastIndexOf(mark)
    if (at >= max / 2) return at + mark.length
  }
  // Never between the two halves of an emoji.
  const code = text.charCodeAt(max - 1)
  return code >= 0xd800 && code <= 0xdbff ? max - 1 : max
}
