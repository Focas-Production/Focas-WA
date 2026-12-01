import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  GraphApiError,
  checkInstagramFollows,
  interactiveToQuickReplies,
  isOutsideWindowError,
  isTransientGraphError,
  listSocialPosts,
  replyToComment,
  sendPrivateReply,
  sendSocialMessage,
  subscribePageToApp,
} from './graph-api'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('interactiveToQuickReplies', () => {
  it('maps buttons to quick replies and folds header/footer into the text', () => {
    const out = interactiveToQuickReplies({
      kind: 'buttons',
      header: 'Hi!',
      body: 'Pick one',
      footer: 'Reply anytime',
      buttons: [
        { id: 'sales', title: 'Talk to sales' },
        { id: 'support', title: 'A very long support button title' },
      ],
    })
    expect(out.text).toBe('Hi!\n\nPick one\n\nReply anytime')
    expect(out.quick_replies).toEqual([
      { content_type: 'text', title: 'Talk to sales', payload: 'sales' },
      { content_type: 'text', title: 'A very long support ', payload: 'support' },
    ])
  })

  it('flattens list rows across sections and caps at 13', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, title: `Row ${i}` }))
    const out = interactiveToQuickReplies({
      kind: 'list',
      body: 'Menu',
      button_label: 'Open',
      sections: [{ rows }, { rows: rows.map((r) => ({ ...r, id: `${r.id}b` })) }],
    })
    expect(out.text).toBe('Menu')
    expect(out.quick_replies).toHaveLength(13)
    expect(out.quick_replies[10].payload).toBe('r0b')
  })
})

describe('isOutsideWindowError', () => {
  it('recognises Messenger and Instagram window errors', () => {
    expect(isOutsideWindowError(new GraphApiError('x', 400, 10, 2018278))).toBe(true)
    expect(isOutsideWindowError(new GraphApiError('x', 400, 100, 2534022))).toBe(true)
    expect(isOutsideWindowError(new GraphApiError('x', 400, 100))).toBe(false)
    expect(isOutsideWindowError(new Error('x'))).toBe(false)
  })
})

describe('sendSocialMessage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends a RESPONSE message to the Page endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message_id: 'm_1' }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await sendSocialMessage({
      pageId: 'PAGE',
      pageAccessToken: 'TOKEN',
      recipientId: 'PSID',
      message: { kind: 'text', text: 'hello' },
    })

    expect(res).toEqual({ messageId: 'm_1' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/PAGE/messages')
    expect(init.headers.Authorization).toBe('Bearer TOKEN')
    expect(JSON.parse(init.body)).toEqual({
      recipient: { id: 'PSID' },
      message: { text: 'hello' },
      messaging_type: 'RESPONSE',
    })
  })

  it('retries with the HUMAN_AGENT tag when the 24h window has closed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: 'outside window', code: 10, error_subcode: 2018278 } }, 400),
      )
      .mockResolvedValueOnce(jsonResponse({ message_id: 'm_2' }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await sendSocialMessage({
      pageId: 'PAGE',
      pageAccessToken: 'TOKEN',
      recipientId: 'PSID',
      message: { kind: 'media', mediaKind: 'document', url: 'https://x/f.pdf' },
    })

    expect(res.messageId).toBe('m_2')
    const retry = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retry.messaging_type).toBe('MESSAGE_TAG')
    expect(retry.tag).toBe('HUMAN_AGENT')
    expect(retry.message.attachment).toEqual({
      type: 'file',
      payload: { url: 'https://x/f.pdf', is_reusable: false },
    })
  })

  it('does not retry other errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { message: 'bad token', code: 190 } }, 401))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      sendSocialMessage({
        pageId: 'PAGE',
        pageAccessToken: 'TOKEN',
        recipientId: 'PSID',
        message: { kind: 'text', text: 'hi' },
      }),
    ).rejects.toThrow('bad token')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('comment automation Graph calls', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('replies under an Instagram comment via /replies and a Facebook one via /comments', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ id: 'reply_1' }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      replyToComment({ channel: 'instagram', commentId: 'C1', pageAccessToken: 'T', message: 'Check DMs' }),
    ).resolves.toEqual({ id: 'reply_1' })
    await replyToComment({ channel: 'messenger', commentId: 'C2', pageAccessToken: 'T', message: 'Hi' })

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/C1\/replies$/)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ message: 'Check DMs' })
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/C2\/comments$/)
  })

  it('sends a private reply by comment id with a quick-reply button', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message_id: 'm_9', recipient_id: 'IGSID' }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await sendPrivateReply({
      pageId: 'PAGE',
      pageAccessToken: 'T',
      commentId: 'C1',
      text: 'Hey!',
      quickReplies: [{ title: 'Send me the link please', payload: 'CA1:x' }],
    })

    expect(res).toEqual({ messageId: 'm_9', recipientId: 'IGSID' })
    expect(fetchMock.mock.calls[0][0]).toContain('/PAGE/messages')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      recipient: { comment_id: 'C1' },
      message: {
        text: 'Hey!',
        quick_replies: [{ content_type: 'text', title: 'Send me the link ple', payload: 'CA1:x' }],
      },
    })
  })

  it('classifies transient vs permanent errors', () => {
    expect(isTransientGraphError(new GraphApiError('throttled', 400, 4))).toBe(true)
    expect(isTransientGraphError(new GraphApiError('bucket', 400, 80002))).toBe(true)
    expect(isTransientGraphError(new GraphApiError('down', 503))).toBe(true)
    expect(isTransientGraphError(new TypeError('fetch failed'))).toBe(true)
    expect(isTransientGraphError(new GraphApiError('perm', 400, 10))).toBe(false)
    expect(isTransientGraphError(new GraphApiError('bad param', 400, 100))).toBe(false)
  })

  it('falls back to messaging fields when the feed subscription is refused', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'no feed', code: 200 } }, 403))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(subscribePageToApp({ pageId: 'PAGE', pageAccessToken: 'T' })).resolves.toEqual({
      feedSubscribed: false,
    })
    expect(fetchMock.mock.calls[0][0]).toContain(',feed')
    expect(fetchMock.mock.calls[1][0]).not.toContain('feed')
  })

  it('reports follow status and fails open to null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ is_user_follow_business: false })))
    await expect(checkInstagramFollows({ igsid: 'U', pageAccessToken: 'T' })).resolves.toBe(false)

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: { message: 'nope', code: 100 } }, 400)))
    await expect(checkInstagramFollows({ igsid: 'U', pageAccessToken: 'T' })).resolves.toBeNull()
  })

  it('normalizes Instagram media for the post picker', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: [
            { id: '1', caption: 'Reel', media_type: 'VIDEO', media_product_type: 'REELS', media_url: 'v.mp4', thumbnail_url: 't.jpg' },
            { id: '2', media_type: 'IMAGE', media_url: 'i.jpg' },
          ],
          paging: { cursors: { after: 'CUR' }, next: 'https://graph/next' },
        }),
      ),
    )
    const res = await listSocialPosts({ channel: 'instagram', externalId: 'IG', pageAccessToken: 'T' })
    expect(res.nextCursor).toBe('CUR')
    expect(res.posts.map((p) => [p.id, p.media_type, p.thumbnail_url])).toEqual([
      ['1', 'REEL', 't.jpg'],
      ['2', 'IMAGE', 'i.jpg'],
    ])
  })
})
