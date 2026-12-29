/** Turning files and webpages into plain text for the knowledge base. */

export const MAX_DOCUMENT_CHARS = 400_000
export const TITLE_MAX = 200

/** A problem the person can fix. The message is shown to them. */
export class SourceError extends Error {}

/** Drops what Postgres refuses (NUL) or search can't use, tidies spacing. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff\u200b]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function checkLength(text: string): string {
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new SourceError(
      `This is too long (${text.length.toLocaleString('en')} characters, the limit is ${MAX_DOCUMENT_CHARS.toLocaleString('en')}). Split it into smaller parts.`,
    )
  }
  return text
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©',
  reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘',
  rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', euro: '€',
  pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', laquo: '«', raquo: '»',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : ''
  })
}

/** Elements whose content isn't the page's text. */
const SKIPPED = ['script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer', 'iframe', 'select', 'head', 'title']

/**
 * Cuts out whole elements by scanning for the tags. A single regex over
 * `<x>…</x>` takes quadratic time on a page with many unclosed tags.
 */
function dropElement(html: string, tag: string): string {
  const open = new RegExp(`<${tag}(?=[\\s/>])`, 'gi')
  const close = new RegExp(`</${tag}\\s*>`, 'gi')
  let out = ''
  let at = 0
  for (;;) {
    open.lastIndex = at
    const start = open.exec(html)
    if (!start) return out + html.slice(at)
    close.lastIndex = start.index
    const end = close.exec(html)
    if (!end) return out + html.slice(at)
    out += html.slice(at, start.index) + '\n'
    at = close.lastIndex
  }
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(html.match(/<title[^>]{0,500}>([^<]{0,1000})/i)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TITLE_MAX)
  // Comments first: they may contain tags.
  let body = html
    .split('<!--')
    .map((part, i) => {
      if (i === 0) return part
      const end = part.indexOf('-->')
      return end === -1 ? '' : part.slice(end + 3)
    })
    .join('')
  for (const tag of SKIPPED) body = dropElement(body, tag)
  const text = decodeEntities(
    body
      // Line breaks in the source mean nothing in HTML.
      .replace(/\s+/g, ' ')
      .replace(/<li(?=[\s/>])[^<>]*>/gi, '\n- ')
      .replace(/<\/?(?:br|tr|dt|dd)(?=[\s/>])[^<>]*>/gi, '\n')
      .replace(/<\/t[dh]\s*>/gi, ' | ')
      .replace(/<\/?(?:p|div|section|article|main|header|aside|h[1-6]|ul|ol|dl|table|blockquote|pre|form|figure|hr)(?=[\s/>])[^<>]*>/gi, '\n\n')
      .replace(/<[a-z/!?][^<>]*>/gi, ''),
  )
  return { title, text: cleanText(text) }
}
