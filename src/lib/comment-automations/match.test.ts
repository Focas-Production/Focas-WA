import { describe, expect, it } from 'vitest'

import {
  MAX_ATTEMPTS,
  buildTemplateVars,
  composeLinkMessage,
  composeOpeningDm,
  composeOpeningDmWithoutButton,
  containsKeyword,
  dedupeKey,
  isCommentAutomationPayload,
  nextAttemptAt,
  parseCommentChange,
  parseTapPayload,
  pickRule,
  pickVariant,
  renderTemplate,
  ruleMatchesComment,
  tapPayload,
  type InboundComment,
} from './match'

const comment = (over: Partial<InboundComment> = {}): InboundComment => ({
  commentId: 'c1',
  postId: 'p1',
  parentCommentId: null,
  fromId: 'u1',
  fromUsername: 'jane',
  fromName: null,
  text: 'LINK please!',
  ...over,
})

const rule = (over: Record<string, unknown> = {}) => ({
  id: 'r',
  post_scope: 'any' as const,
  post_ids: [] as string[],
  match_mode: 'keywords' as const,
  keywords: ['link'],
  exclude_keywords: [] as string[],
  include_replies: false,
  created_at: '2026-01-01T00:00:00Z',
  ...over,
})

describe('parseCommentChange', () => {
  it('parses an Instagram comment', () => {
    expect(
      parseCommentChange('instagram', {
        field: 'comments',
        value: { id: '179', text: 'hi', from: { id: '42', username: 'jane' }, media: { id: 'm1' } },
      }),
    ).toEqual({
      commentId: '179',
      postId: 'm1',
      parentCommentId: null,
      fromId: '42',
      fromUsername: 'jane',
      fromName: null,
      text: 'hi',
    })
  })

  it('marks Instagram replies via parent_id', () => {
    const c = parseCommentChange('instagram', {
      field: 'comments',
      value: { id: '2', parent_id: '1', text: 'x', from: { id: '42' }, media: { id: 'm1' } },
    })
    expect(c?.parentCommentId).toBe('1')
  })

  it('treats a Facebook comment whose parent is the post as top-level', () => {
    const c = parseCommentChange('messenger', {
      field: 'feed',
      value: {
        item: 'comment',
        verb: 'add',
        comment_id: 'pg_1_9',
        post_id: 'pg_1',
        parent_id: 'pg_1',
        message: 'Price?',
        from: { id: '77', name: 'Jane Doe' },
      },
    })
    expect(c).toMatchObject({ commentId: 'pg_1_9', postId: 'pg_1', parentCommentId: null, fromName: 'Jane Doe', text: 'Price?' })
  })

  it('ignores Facebook edits, removals and non-comment items', () => {
    const base = { item: 'comment', comment_id: 'x', post_id: 'p', message: 'm' }
    expect(parseCommentChange('messenger', { field: 'feed', value: { ...base, verb: 'edited' } })).toBeNull()
    expect(parseCommentChange('messenger', { field: 'feed', value: { ...base, verb: 'remove' } })).toBeNull()
    expect(parseCommentChange('messenger', { field: 'feed', value: { ...base, verb: 'add', item: 'reaction' } })).toBeNull()
  })

  it('ignores unrelated fields and malformed values', () => {
    expect(parseCommentChange('instagram', { field: 'mentions', value: { id: '1' } })).toBeNull()
    expect(parseCommentChange('instagram', { field: 'comments' })).toBeNull()
    expect(parseCommentChange('instagram', { field: 'comments', value: { text: 'no id' } })).toBeNull()
  })
})

describe('containsKeyword', () => {
  it('matches whole words case-insensitively', () => {
    expect(containsKeyword('Send me the LINK!', 'link')).toBe(true)
    expect(containsKeyword('I linked it', 'link')).toBe(false)
    expect(containsKeyword('price?', 'Price')).toBe(true)
  })

  it('matches phrases with flexible whitespace', () => {
    expect(containsKeyword('how   much is it', 'how much')).toBe(true)
  })

  it('matches emoji and symbol keywords inside words', () => {
    expect(containsKeyword('fire🔥🔥', '🔥')).toBe(true)
    expect(containsKeyword('see #promo2026', '#promo')).toBe(false)
    expect(containsKeyword('see #promo now', '#promo')).toBe(true)
  })

  it('handles non-Latin scripts', () => {
    expect(containsKeyword('가격 알려주세요', '가격')).toBe(true)
  })

  it('never matches an empty keyword', () => {
    expect(containsKeyword('anything', '   ')).toBe(false)
  })
})

describe('ruleMatchesComment / pickRule', () => {
  it('skips replies unless include_replies', () => {
    const reply = comment({ parentCommentId: 'c0' })
    expect(ruleMatchesComment(rule(), reply)).toBe(false)
    expect(ruleMatchesComment(rule({ include_replies: true }), reply)).toBe(true)
  })

  it('restricts to specific posts', () => {
    expect(ruleMatchesComment(rule({ post_scope: 'specific', post_ids: ['p2'] }), comment())).toBe(false)
    expect(ruleMatchesComment(rule({ post_scope: 'specific', post_ids: ['p1'] }), comment())).toBe(true)
  })

  it('applies exclude keywords even in any-comment mode', () => {
    const r = rule({ match_mode: 'any', exclude_keywords: ['scam'] })
    expect(ruleMatchesComment(r, comment({ text: 'this is a scam' }))).toBe(false)
    expect(ruleMatchesComment(r, comment({ text: 'nice' }))).toBe(true)
  })

  it('prefers specific-post and keyword rules over catch-alls', () => {
    const anyAny = rule({ id: 'any', match_mode: 'any', created_at: '2025-01-01T00:00:00Z' })
    const anyKw = rule({ id: 'kw' })
    const specificAny = rule({ id: 'post', post_scope: 'specific', post_ids: ['p1'], match_mode: 'any' })
    expect(pickRule([anyAny, anyKw], comment())?.id).toBe('kw')
    expect(pickRule([anyAny, anyKw, specificAny], comment())?.id).toBe('post')
    expect(pickRule([anyKw], comment({ text: 'nothing relevant' }))).toBeNull()
  })

  it('breaks ties by age', () => {
    const older = rule({ id: 'old', created_at: '2025-01-01T00:00:00Z' })
    const newer = rule({ id: 'new', created_at: '2026-06-01T00:00:00Z' })
    expect(pickRule([newer, older], comment())?.id).toBe('old')
  })
})

describe('dedupeKey', () => {
  it('needs a commenter id', () => {
    expect(dedupeKey('a', 'p', 'u')).toBe('a:p:u')
    expect(dedupeKey('a', null, 'u')).toBe('a:-:u')
    expect(dedupeKey('a', 'p', null)).toBeNull()
  })
})

describe('templates', () => {
  it('builds vars from a username only', () => {
    expect(buildTemplateVars({ username: '@jane' })).toEqual({ username: 'jane', name: '@jane', first_name: '@jane' })
  })

  it('builds vars from a full name', () => {
    expect(buildTemplateVars({ name: 'Jane Doe' })).toEqual({ username: null, name: 'Jane Doe', first_name: 'Jane' })
  })

  it('renders placeholders with graceful fallbacks', () => {
    expect(renderTemplate('Hey {{first_name}}! @{{ username }}', { first_name: 'Jane', username: 'jane' })).toBe('Hey Jane! @jane')
    expect(renderTemplate('Hey {{first_name}}!', {})).toBe('Hey there!')
    expect(renderTemplate('Thanks {{username}} ok', {})).toBe('Thanks ok')
    expect(renderTemplate('Keep {{unknown}}', {})).toBe('Keep {{unknown}}')
  })

  it('picks a non-empty variant', () => {
    expect(pickVariant(['', '  ', 'a', 'b'], () => 0)).toBe('a')
    expect(pickVariant(['a', 'b'], () => 0.9999)).toBe('b')
    expect(pickVariant(['', ' '])).toBeNull()
  })
})

describe('DM composition', () => {
  const base = { dm_text: 'Hi {{first_name}}', dm_button_title: 'Send link', link_text: 'Here you go', link_url: 'https://x.co' }
  const vars = { first_name: 'Jane' }
  const eventId = '0f8fad5b-d9cb-469f-a165-70867728950e'

  it('holds the link behind the button', () => {
    expect(composeOpeningDm(base, eventId, vars)).toEqual({
      text: 'Hi Jane',
      button: { title: 'Send link', payload: `CA1:${eventId}` },
    })
  })

  it('folds the link into the DM without a button', () => {
    expect(composeOpeningDm({ ...base, dm_button_title: '' }, eventId, vars)).toEqual({
      text: 'Hi Jane\n\nHere you go\n\nhttps://x.co',
      button: null,
    })
    expect(composeOpeningDmWithoutButton(base, vars)).toBe('Hi Jane\n\nHere you go\n\nhttps://x.co')
  })

  it('composes link messages from either part', () => {
    expect(composeLinkMessage({ ...base, link_text: null }, vars)).toBe('https://x.co')
    expect(composeLinkMessage({ ...base, link_url: '' }, vars)).toBe('Here you go')
  })

  it('round-trips tap payloads and rejects junk', () => {
    expect(parseTapPayload(tapPayload(eventId))).toBe(eventId)
    expect(isCommentAutomationPayload('CA1:whatever')).toBe(true)
    expect(parseTapPayload('CA1:not-a-uuid')).toBeNull()
    expect(isCommentAutomationPayload('sales')).toBe(false)
    expect(isCommentAutomationPayload(null)).toBe(false)
  })
})

describe('nextAttemptAt', () => {
  it('backs off and gives up after MAX_ATTEMPTS', () => {
    const now = 0
    expect(nextAttemptAt(1, now)?.getTime()).toBe(60_000)
    expect(nextAttemptAt(2, now)?.getTime()).toBe(5 * 60_000)
    expect(nextAttemptAt(4, now)?.getTime()).toBe(60 * 60_000)
    expect(nextAttemptAt(MAX_ATTEMPTS, now)).toBeNull()
  })
})
