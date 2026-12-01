import { describe, expect, it } from 'vitest'

import { activationIssues, normalizeCommentAutomationInput } from './validate'
import { emptyCommentAutomationInput } from './types'

const CHANNEL = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('normalizeCommentAutomationInput', () => {
  it('returns only the keys present (PATCH semantics)', () => {
    const { data, errors } = normalizeCommentAutomationInput({ is_active: true })
    expect(errors).toEqual([])
    expect(data).toEqual({ is_active: true })
  })

  it('trims, dedupes and drops empty list entries', () => {
    const { data } = normalizeCommentAutomationInput({ keywords: [' Link ', 'link', '', 'PRICE', 3] })
    expect(data.keywords).toEqual(['Link', 'PRICE'])
  })

  it('rejects bad types, over-limit values and bad URLs', () => {
    const { errors } = normalizeCommentAutomationInput({
      name: '',
      is_active: 'yes',
      post_scope: 'some',
      dm_button_title: 'x'.repeat(21),
      link_url: 'javascript:alert(1)',
      social_channel_id: 'nope',
      tag_ids: ['not-a-uuid'],
    })
    expect(errors).toEqual(
      expect.arrayContaining([
        'name is required',
        'is_active must be true or false',
        'post_scope must be any or specific',
        'dm_button_title must be at most 20 characters',
        'link_url must be a valid http(s) URL',
        'social_channel_id must be a channel id',
        'tag_ids must be tag ids',
      ]),
    )
  })

  it('keeps only well-formed post previews', () => {
    const { data } = normalizeCommentAutomationInput({
      posts: [{ id: 'p1', caption: 'c', extra: 1 }, { caption: 'no id' }, null],
    })
    expect(data.posts).toEqual([
      { id: 'p1', caption: 'c', media_type: null, thumbnail_url: null, permalink: null, timestamp: null },
    ])
  })
})

describe('activationIssues', () => {
  const valid = {
    ...emptyCommentAutomationInput(),
    name: 'Promo',
    social_channel_id: CHANNEL,
    keywords: ['link'],
    public_replies: ['Check your DMs!'],
    dm_text: 'Hey!',
    dm_button_title: 'Send it',
    link_url: 'https://example.com',
  }

  it('accepts a complete rule', () => {
    expect(activationIssues(valid, 'instagram')).toEqual([])
  })

  it('requires a channel, a keyword, an action and content', () => {
    expect(activationIssues({ ...valid, social_channel_id: null }, null)).toHaveLength(1)
    expect(activationIssues({ ...valid, keywords: [] }, 'instagram')).toHaveLength(1)
    expect(activationIssues({ ...valid, post_scope: 'specific', post_ids: [] }, 'instagram')).toHaveLength(1)
    expect(activationIssues({ ...valid, public_reply_enabled: false, dm_enabled: false }, 'instagram')).toHaveLength(1)
    expect(activationIssues({ ...valid, public_replies: ['  '] }, 'instagram')).toHaveLength(1)
    expect(activationIssues({ ...valid, dm_text: '' }, 'instagram')).toHaveLength(1)
    expect(activationIssues({ ...valid, link_url: '', link_text: '' }, 'instagram')).toHaveLength(1)
  })

  it('limits the follow gate to Instagram with a button and message', () => {
    const gated = { ...valid, require_follow: true, follow_gate_text: 'Follow us first' }
    expect(activationIssues(gated, 'instagram')).toEqual([])
    expect(activationIssues(gated, 'messenger')).toHaveLength(1)
    expect(activationIssues({ ...gated, dm_button_title: '' }, 'instagram')).toEqual(
      expect.arrayContaining(['The follow check needs a DM button.']),
    )
    expect(activationIssues({ ...gated, follow_gate_text: '' }, 'instagram')).toHaveLength(1)
  })
})
