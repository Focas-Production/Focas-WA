// ============================================================
// Input normalization + activation checks for comment automations.
//
// `normalizeCommentAutomationInput` coerces an untrusted request body
// into a well-typed patch, rejecting only malformed values (wrong
// types, over-limit lengths, bad URLs). Drafts may be incomplete —
// `activationIssues` is the stricter gate applied whenever the saved
// rule would be active, mirroring the automations builder.
// ============================================================

import {
  COMMENT_AUTOMATION_LIMITS as L,
  type CommentAutomationInput,
  type CommentAutomationPost,
  type CommentChannel,
} from './types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface NormalizeResult {
  data: Partial<CommentAutomationInput>
  errors: string[]
}

function optionalText(v: unknown, max: number, field: string, errors: string[]): string | null {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') {
    errors.push(`${field} must be a string`)
    return null
  }
  const t = v.trim()
  if (t.length > max) errors.push(`${field} must be at most ${max} characters`)
  return t || null
}

function stringList(
  v: unknown,
  opts: { maxItems: number; maxLength: number; field: string },
  errors: string[],
): string[] {
  if (!Array.isArray(v)) {
    errors.push(`${opts.field} must be a list`)
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (!t) continue
    if (t.length > opts.maxLength) {
      errors.push(`Each ${opts.field} entry must be at most ${opts.maxLength} characters`)
      continue
    }
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  if (out.length > opts.maxItems) errors.push(`${opts.field} can have at most ${opts.maxItems} entries`)
  return out.slice(0, opts.maxItems)
}

export function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

function posts(v: unknown, errors: string[]): CommentAutomationPost[] {
  if (!Array.isArray(v)) {
    errors.push('posts must be a list')
    return []
  }
  const clip = (x: unknown, n: number) => (typeof x === 'string' ? x.slice(0, n) : null)
  return v
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string')
    .slice(0, L.postsMax)
    .map((p) => ({
      id: String(p.id).slice(0, 200),
      caption: clip(p.caption, 300),
      media_type: clip(p.media_type, 40),
      thumbnail_url: clip(p.thumbnail_url, 2000),
      permalink: clip(p.permalink, 2000),
      timestamp: clip(p.timestamp, 40),
    }))
}

/**
 * Coerce an untrusted body. Only keys present in `raw` are returned,
 * so the same function serves POST (full) and PATCH (partial).
 */
export function normalizeCommentAutomationInput(raw: unknown): NormalizeResult {
  const errors: string[] = []
  const data: Partial<CommentAutomationInput> = {}
  if (!raw || typeof raw !== 'object') return { data, errors: ['Invalid body'] }
  const b = raw as Record<string, unknown>
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k)
  const bool = (k: keyof CommentAutomationInput) => {
    if (!has(k)) return
    if (typeof b[k] !== 'boolean') errors.push(`${k} must be true or false`)
    else (data as Record<string, unknown>)[k] = b[k]
  }

  if (has('name')) {
    const name = optionalText(b.name, L.nameMax, 'name', errors)
    if (!name) errors.push('name is required')
    else data.name = name
  }
  if (has('social_channel_id')) {
    if (b.social_channel_id !== null && (typeof b.social_channel_id !== 'string' || !UUID_RE.test(b.social_channel_id))) {
      errors.push('social_channel_id must be a channel id')
    } else {
      data.social_channel_id = (b.social_channel_id as string | null) ?? null
    }
  }

  bool('is_active')
  bool('include_replies')
  bool('once_per_user')
  bool('public_reply_enabled')
  bool('dm_enabled')
  bool('require_follow')

  if (has('post_scope')) {
    if (b.post_scope !== 'any' && b.post_scope !== 'specific') errors.push('post_scope must be any or specific')
    else data.post_scope = b.post_scope
  }
  if (has('match_mode')) {
    if (b.match_mode !== 'any' && b.match_mode !== 'keywords') errors.push('match_mode must be any or keywords')
    else data.match_mode = b.match_mode
  }
  if (has('post_ids')) {
    data.post_ids = stringList(b.post_ids, { maxItems: L.postsMax, maxLength: 200, field: 'post_ids' }, errors)
  }
  if (has('posts')) data.posts = posts(b.posts, errors)
  if (has('keywords')) {
    data.keywords = stringList(b.keywords, { maxItems: L.keywordsMax, maxLength: L.keywordLengthMax, field: 'keywords' }, errors)
  }
  if (has('exclude_keywords')) {
    data.exclude_keywords = stringList(
      b.exclude_keywords,
      { maxItems: L.keywordsMax, maxLength: L.keywordLengthMax, field: 'exclude_keywords' },
      errors,
    )
  }
  if (has('public_replies')) {
    data.public_replies = stringList(
      b.public_replies,
      { maxItems: L.publicRepliesMax, maxLength: L.publicReplyLengthMax, field: 'public_replies' },
      errors,
    )
  }
  if (has('dm_text')) data.dm_text = optionalText(b.dm_text, L.dmTextMax, 'dm_text', errors)
  if (has('dm_button_title')) {
    data.dm_button_title = optionalText(b.dm_button_title, L.buttonTitleMax, 'dm_button_title', errors)
  }
  if (has('link_text')) data.link_text = optionalText(b.link_text, L.dmTextMax, 'link_text', errors)
  if (has('link_url')) {
    const url = optionalText(b.link_url, L.urlMax, 'link_url', errors)
    if (url && !isHttpUrl(url)) errors.push('link_url must be a valid http(s) URL')
    data.link_url = url
  }
  if (has('follow_gate_text')) {
    data.follow_gate_text = optionalText(b.follow_gate_text, L.dmTextMax, 'follow_gate_text', errors)
  }
  if (has('follow_gate_button')) {
    data.follow_gate_button = optionalText(b.follow_gate_button, L.buttonTitleMax, 'follow_gate_button', errors)
  }
  if (has('tag_ids')) {
    const ids = stringList(b.tag_ids, { maxItems: L.tagsMax, maxLength: 36, field: 'tag_ids' }, errors)
    if (ids.some((id) => !UUID_RE.test(id))) errors.push('tag_ids must be tag ids')
    else data.tag_ids = ids
  }

  return { data, errors }
}

/**
 * What would stop this rule from doing anything useful. Empty = the
 * rule may be active.
 */
export function activationIssues(
  rule: Partial<CommentAutomationInput>,
  channel: CommentChannel | null,
): string[] {
  const issues: string[] = []
  if (!rule.social_channel_id || !channel) issues.push('Choose a connected Instagram account or Facebook Page.')
  if (rule.post_scope === 'specific' && !(rule.post_ids?.length)) issues.push('Pick at least one post, or switch to "any post".')
  if (rule.match_mode === 'keywords' && !(rule.keywords?.length)) issues.push('Add at least one keyword, or switch to "any comment".')
  if (!rule.public_reply_enabled && !rule.dm_enabled) issues.push('Turn on a public reply, a DM, or both.')
  if (rule.public_reply_enabled && !(rule.public_replies ?? []).some((r) => r.trim())) {
    issues.push('Add at least one public reply.')
  }
  if (rule.dm_enabled) {
    const hasLink = !!(rule.link_text?.trim() || rule.link_url?.trim())
    if (!rule.dm_text?.trim()) issues.push('Write the DM message.')
    if (rule.dm_button_title?.trim() && !hasLink) {
      issues.push('Add the message (or link) to send when the button is tapped.')
    }
    if (rule.require_follow) {
      if (channel !== 'instagram') issues.push('The follow check is only available on Instagram.')
      if (!rule.dm_button_title?.trim()) issues.push('The follow check needs a DM button.')
      if (!rule.follow_gate_text?.trim()) issues.push('Write the message asking people to follow you.')
    }
  } else if (rule.require_follow) {
    issues.push('The follow check needs the DM turned on.')
  }
  return issues
}
