import { describe, expect, it } from 'vitest'
import { mediaOnlySummary, triageInputFor } from './inbound'

describe('triageInputFor', () => {
  it('plain text passes through', () => {
    expect(triageInputFor({ type: 'text' }, '  Can I pay?  ')).toEqual({ latestText: 'Can I pay?', mediaOnly: false })
  })
  it('document without caption → filename marked as a file, mediaOnly', () => {
    // the webhook's inboundText for a document is caption || filename
    expect(triageInputFor({ type: 'document', document: { filename: 'Resume.pdf' } }, 'Resume.pdf'))
      .toEqual({ latestText: '[document: Resume.pdf]', mediaOnly: true })
  })
  it('document with caption → caption goes to the AI', () => {
    expect(triageInputFor({ type: 'document', document: { filename: 'r.pdf', caption: 'fee receipt' } }, 'fee receipt'))
      .toEqual({ latestText: '[document] fee receipt', mediaOnly: false })
  })
  it('image / video caption handled; bare image / audio / sticker are mediaOnly', () => {
    expect(triageInputFor({ type: 'image', image: { caption: 'payment failed' } }, 'payment failed').mediaOnly).toBe(false)
    expect(triageInputFor({ type: 'video', video: { caption: ' ' } }, '')).toEqual({ latestText: '[video]', mediaOnly: true })
    expect(triageInputFor({ type: 'image' }, '')).toEqual({ latestText: '[image]', mediaOnly: true })
    expect(triageInputFor({ type: 'audio' }, '')).toEqual({ latestText: '[audio]', mediaOnly: true })
    expect(triageInputFor({ type: 'sticker' }, '')).toEqual({ latestText: '[sticker]', mediaOnly: true })
  })
  it('interactive reply text is real text; empty location is mediaOnly', () => {
    expect(triageInputFor({ type: 'interactive' }, 'Fees')).toEqual({ latestText: 'Fees', mediaOnly: false })
    expect(triageInputFor({ type: 'location' }, '')).toEqual({ latestText: '[location]', mediaOnly: true })
    expect(triageInputFor({}, '')).toEqual({ latestText: '[message]', mediaOnly: true })
  })
})

describe('mediaOnlySummary', () => {
  it('describes the attachment without inventing anything', () => {
    expect(mediaOnlySummary('[document: a.pdf]')).toBe('Student sent a document (a.pdf) without any message.')
    expect(mediaOnlySummary('[image]')).toBe('Student sent a photo without any message.')
    expect(mediaOnlySummary('[location]')).toBe('Student sent an attachment without any message.')
  })
})

describe('mediaOpensTicket', async () => {
  const { mediaOpensTicket } = await import('./inbound')
  it('files open a ticket; stickers / locations / unknown do not', () => {
    for (const t of ['[image]', '[video]', '[audio]', '[document]', '[document: a.pdf]']) expect(mediaOpensTicket(t)).toBe(true)
    for (const t of ['[sticker]', '[location]', '[contacts]', '[document: ]', 'hello', '[image] caption']) expect(mediaOpensTicket(t)).toBe(false)
  })
})
