import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { fileToText, MAX_FILE_BYTES } from './file'
import { checkLength, cleanText, htmlToText, SourceError, TITLE_MAX } from './text'

const TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5

/** "example.com/fees" → "https://example.com/fees". Throws when unusable. */
export function normalizeUrl(raw: string): string {
  const typed = raw.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[^/]+:\d+(\/|$)/.test(typed)
    ? typed
    : `https://${typed}`
  if (!typed || typed.length > 2000 || !URL.canParse(withScheme)) {
    throw new SourceError('Enter a full web address, like https://example.com/fees.')
  }
  const url = new URL(withScheme)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new SourceError('The address must start with http:// or https://.')
  }
  if (url.username || url.password) {
    throw new SourceError("The address can't contain a user name or password.")
  }
  url.hash = ''
  return url.toString()
}

async function readLimited(res: Response): Promise<Uint8Array> {
  const reader = res.body?.getReader()
  if (!reader) return new Uint8Array()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_FILE_BYTES) {
      await reader.cancel()
      throw new SourceError('The page is too large to read.')
    }
    parts.push(value)
  }
  return new Uint8Array(Buffer.concat(parts))
}

function decode(bytes: Uint8Array, contentType: string): string {
  const inHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1]
  const inPage = new TextDecoder('latin1')
    .decode(bytes.subarray(0, 2048))
    .match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1]
  try {
    return new TextDecoder(inHeader ?? inPage ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

export async function webpageToText(
  rawUrl: string,
): Promise<{ url: string; title: string; text: string }> {
  const url = normalizeUrl(rawUrl)
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let at = url
  let res: Response
  try {
    for (let hop = 0; ; hop++) {
      // Checked on every hop: a public page could redirect to an internal one.
      if (!(await isDeliverableUrl(at))) {
        throw new SourceError("This address can't be reached. Check it and try again.")
      }
      res = await fetch(at, {
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; KnowledgeBot/1.0)',
          Accept: 'text/html,application/xhtml+xml,text/plain,application/pdf',
        },
      })
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (!next) break
      await res.body?.cancel()
      if (hop >= MAX_REDIRECTS) throw new SourceError('The page redirects too many times.')
      at = normalizeUrl(new URL(next, at).toString())
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new SourceError(
        `The website answered with an error (${res.status}). The page must be public.`,
      )
    }
    const type = (res.headers.get('content-type') ?? 'text/html').toLowerCase()
    const fallbackTitle = `${new URL(url).hostname}${new URL(url).pathname}`
      .replace(/\/$/, '')
      .slice(0, TITLE_MAX)
    if (type.includes('application/pdf')) {
      return { url, title: fallbackTitle, text: await fileToText('page.pdf', await readLimited(res)) }
    }
    const isHtml = type.includes('html')
    if (!isHtml && !type.startsWith('text/')) {
      await res.body?.cancel()
      throw new SourceError('This address is not a webpage.')
    }
    const source = decode(await readLimited(res), type)
    const page = isHtml ? htmlToText(source) : { title: '', text: cleanText(source) }
    if (page.text.replace(/\s/g, '').length < 20) {
      throw new SourceError(
        'No text found on this page. It may load its content with JavaScript or need a login. Paste the text instead.',
      )
    }
    return { url, title: page.title || fallbackTitle, text: checkLength(page.text) }
  } catch (err) {
    if (err instanceof SourceError) throw err
    if (signal.aborted) throw new SourceError('The website took too long to answer.')
    throw new SourceError("This page can't be opened. Check the address and try again.")
  }
}
