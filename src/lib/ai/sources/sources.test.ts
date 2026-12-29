import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ deliverable: vi.fn() }))
vi.mock('@/lib/webhooks/ssrf', () => ({ isDeliverableUrl: h.deliverable }))

import { fileToText, MAX_FILE_BYTES } from './file'
import { cleanText, htmlToText, MAX_DOCUMENT_CHARS } from './text'
import { normalizeUrl, webpageToText } from './webpage'

const bytes = (s: string) => new TextEncoder().encode(s)

/** A small valid PDF with one line of text per page ('' = a blank page). */
function pdf(...pages: string[]): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((text, i) => {
      const stream = text ? `BT /F1 12 Tf 50 700 Td (${text}) Tj ET` : ''
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ]
    }),
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return bytes(out)
}

describe('fileToText', () => {
  it('reads every page of a PDF', async () => {
    const text = await fileToText('Fees.PDF', pdf('Foundation fee is 45000', 'Refund within 7 days'))
    expect(text).toBe('Foundation fee is 45000\n\nRefund within 7 days')
  })
  it.each([
    ['a scan', 'scan.pdf', pdf('', ''), /No text found/],
    ['a damaged PDF', 'x.pdf', bytes('not a pdf at all'), /can't be read/],
    ['an empty file', 'x.txt', bytes(''), /empty/],
    ['only spaces', 'x.txt', bytes(' \n '), /empty/],
    ['another type', 'x.exe', bytes('MZ'), /PDF, TXT/],
    ['no extension', 'README', bytes('hi'), /PDF, TXT/],
    ['binary named .txt', 'x.txt', new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), /not plain text/],
    ['too many bytes', 'x.txt', new Uint8Array(MAX_FILE_BYTES + 1), /8 MB/],
    ['too much text', 'x.txt', bytes('a'.repeat(MAX_DOCUMENT_CHARS + 1)), /too long/],
  ])('refuses %s', async (_what, name, data, message) => {
    await expect(fileToText(name, data)).rejects.toThrow(message)
  })
  it('keeps other scripts and drops the BOM', async () => {
    expect(await fileToText('a.md', bytes('\ufeffகட்டணம் 4500'))).toBe('கட்டணம் 4500')
  })
})

describe('text', () => {
  it('drops characters Postgres refuses and tidies spacing', () => {
    expect(cleanText('a\u0000b \t c\r\n\r\n\r\n\r\nd  \n e')).toBe('ab c\n\nd\ne')
  })
  it('turns a page into readable text', () => {
    const { title, text } = htmlToText(`<html><head><title>Fees &amp; dates</title><style>p{}</style></head>
      <body><nav><a>Home</a></nav><script>if (a < b) { "</p>" }</script><!-- <p>old</p> -->
      <h1>Course
      fees</h1><p>Foundation: &#8377;45,000<br/>GST&nbsp;extra</p>
      <ul><li>May</li><li class="x">Nov</li></ul>
      <table><tr><td>Batch</td><td>Fee</td></tr></table><p>5 < 6</p><footer>©</footer></body></html>`)
    expect(title).toBe('Fees & dates')
    expect(text).toBe('Course fees\n\nFoundation: ₹45,000\nGST extra\n\n- May\n- Nov\n\nBatch | Fee |\n\n5 < 6')
  })
  it('survives broken entities and unclosed tags', () => {
    expect(htmlToText('<p>&#0;&#xD800;&bogus; A<script>').text).toBe('&bogus; A')
  })
  it('stays fast on hostile markup', () => {
    const start = performance.now()
    for (const piece of ['<script', '<script>', '<!--', '<p ', '</', '&#', '<title>']) {
      htmlToText(piece.repeat(200_000))
    }
    expect(performance.now() - start).toBeLessThan(5000)
  })
})

describe('normalizeUrl', () => {
  it.each([
    ['example.com/fees', 'https://example.com/fees'],
    [' http://example.com/#top ', 'http://example.com/'],
    ['example.com:8080/x', 'https://example.com:8080/x'],
  ])('%s → %s', (raw, url) => expect(normalizeUrl(raw)).toBe(url))
  it.each(['', '   ', 'javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@example.com', 'https://'])(
    'refuses %j',
    (raw) => expect(() => normalizeUrl(raw)).toThrow(),
  )
})

describe('webpageToText', () => {
  const fetchMock = vi.fn()
  const page = (body: BodyInit, type = 'text/html; charset=utf-8', init: ResponseInit = {}) =>
    new Response(body, { ...init, headers: { 'content-type': type, ...init.headers } })
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    h.deliverable.mockReset().mockResolvedValue(true)
  })
  const LONG = '<title>Fees</title><p>The Foundation course costs 45000 rupees.</p>'

  it('reads a page', async () => {
    fetchMock.mockResolvedValue(page(LONG))
    expect(await webpageToText('example.com/fees')).toEqual({
      url: 'https://example.com/fees',
      title: 'Fees',
      text: 'The Foundation course costs 45000 rupees.',
    })
  })
  it('names an untitled page after its address, and reads a linked PDF', async () => {
    fetchMock.mockResolvedValue(page(pdf('Foundation fee is 45000') as BodyInit, 'application/pdf'))
    expect(await webpageToText('https://example.com/fees.pdf')).toMatchObject({
      title: 'example.com/fees.pdf',
      text: 'Foundation fee is 45000',
    })
  })
  it('uses the charset the page declares', async () => {
    const body = Buffer.from('<meta charset="windows-1252"><p>Café prices are listed here now</p>', 'latin1')
    fetchMock.mockResolvedValue(page(body, 'text/html'))
    expect((await webpageToText('example.com')).text).toContain('Café')
  })
  it('follows redirects but checks each address', async () => {
    fetchMock.mockResolvedValueOnce(page('', 'text/html', { status: 302, headers: { location: 'http://169.254.169.254/' } }))
    h.deliverable.mockImplementation(async (u: string) => !u.includes('169.254'))
    await expect(webpageToText('example.com')).rejects.toThrow(/can't be reached/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('gives up on a redirect loop', async () => {
    fetchMock.mockImplementation(async () => page('', 'text/html', { status: 301, headers: { location: '/again' } }))
    await expect(webpageToText('example.com')).rejects.toThrow(/too many times/)
  })
  it.each([
    ['an error page', () => page('x', 'text/html', { status: 404 }), /404/],
    ['an image', () => page('x', 'image/png'), /not a webpage/],
    ['an empty app shell', () => page('<div id="root"></div>'), /No text found/],
    ['a huge page', () => page(new Uint8Array(MAX_FILE_BYTES + 1)), /too large/],
  ])('refuses %s', async (_what, res, message) => {
    fetchMock.mockImplementation(async () => res())
    await expect(webpageToText('example.com')).rejects.toThrow(message)
  })
  it('explains a failed connection without the technical error', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed ECONNREFUSED'))
    await expect(webpageToText('example.com')).rejects.toThrow("This page can't be opened")
  })
})
