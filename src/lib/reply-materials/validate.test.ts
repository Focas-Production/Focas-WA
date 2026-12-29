import { describe, expect, it } from 'vitest'
import { parseMaterial } from './validate'

const img = { name: 'a', kind: 'image', media_url: 'https://x.test/a.png' }

describe('parseMaterial', () => {
  it('trims text and clears media fields', () => {
    expect(parseMaterial({ name: ' Hi ', kind: 'text', content_text: ' hello ', media_url: 'https://x' })).toEqual({
      ok: true,
      value: { name: 'Hi', kind: 'text', content_text: 'hello', media_url: null, filename: null },
    })
  })
  it.each([
    null,
    {},
    { name: 'a', kind: 'text', content_text: '   ' },
    { name: ' ', kind: 'text', content_text: 'x' },
    { name: 'a'.repeat(121), kind: 'text', content_text: 'x' },
    { name: 'a', kind: 'audio', media_url: 'https://x.test/a' },
    { name: 'a', kind: 'text', content_text: 'x'.repeat(4097) },
    { name: 'a', kind: 'image' },
    { ...img, media_url: 'http://x.test/a.png' },
    { ...img, media_url: 'javascript:alert(1)' },
    { ...img, media_url: 'not a url' },
    { ...img, content_text: 'x'.repeat(1025) },
  ])('rejects %j', (body) => {
    expect(parseMaterial(body).ok).toBe(false)
  })
  it('keeps a filename for documents only, and no caption on stickers', () => {
    const doc = parseMaterial({ ...img, kind: 'document', filename: 'p.pdf', content_text: 'c' })
    expect(doc.ok && doc.value).toMatchObject({ filename: 'p.pdf', content_text: 'c' })
    const sticker = parseMaterial({ ...img, kind: 'sticker', filename: 's.webp', content_text: 'c' })
    expect(sticker.ok && sticker.value).toMatchObject({ filename: null, content_text: null })
  })
})
