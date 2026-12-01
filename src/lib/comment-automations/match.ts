// ============================================================
// Pure logic for comment automations: webhook parsing, rule
// matching, message composition. No I/O — unit tested directly.
// ============================================================

import type { CommentAutomation, CommentChannel } from './types'

// ------------------------------------------------------------
// Webhook parsing
// ------------------------------------------------------------

/** One `entry[].changes[]` item from the Instagram / Page webhook. */
export interface SocialChange {
  field?: string
  value?: Record<string, unknown>
}

/** A comment normalized across Instagram and Facebook. */
export interface InboundComment {
  commentId: string
  postId: string | null
  /** Id of the comment this one replies to; null for top-level comments. */
  parentCommentId: string | null
  fromId: string | null
  fromUsername: string | null
  fromName: string | null
  text: string
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
}

/**
 * Instagram: field `comments`, value `{ id, text, from: {id, username},
 * media: {id}, parent_id? }` — parent_id only on replies.
 *
 * Facebook Page: field `feed`, value `{ item: 'comment', verb: 'add',
 * comment_id, post_id, parent_id, message, from: {id, name} }` — for a
 * top-level comment parent_id equals post_id.
 *
 * Anything else (edits, removals, likes, posts, live comments) → null.
 */
export function parseCommentChange(
  channel: CommentChannel,
  change: SocialChange,
): InboundComment | null {
  const value = obj(change?.value)
  if (!value) return null

  if (channel === 'instagram') {
    if (change.field !== 'comments') return null
    const commentId = str(value.id)
    if (!commentId) return null
    const from = obj(value.from)
    const media = obj(value.media)
    return {
      commentId,
      postId: str(media?.id),
      parentCommentId: str(value.parent_id),
      fromId: str(from?.id),
      fromUsername: str(from?.username),
      fromName: null,
      text: str(value.text) ?? '',
    }
  }

  if (change.field !== 'feed') return null
  if (value.item !== 'comment' || value.verb !== 'add') return null
  const commentId = str(value.comment_id)
  if (!commentId) return null
  const from = obj(value.from)
  const postId = str(value.post_id)
  const parentId = str(value.parent_id)
  return {
    commentId,
    postId,
    parentCommentId: parentId && parentId !== postId ? parentId : null,
    fromId: str(from?.id),
    fromUsername: null,
    fromName: str(from?.name),
    text: str(value.message) ?? '',
  }
}

// ------------------------------------------------------------
// Matching
// ------------------------------------------------------------

export function normalizeText(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const WORD_CHAR = /[\p{L}\p{N}]/u

/**
 * Whole-word, case-insensitive "contains". "link" matches "Link please!"
 * but not "linked". Boundaries are only enforced on sides where the
 * keyword itself starts/ends with a letter or digit, so emoji and
 * punctuation keywords ("🔥", "#promo") still match inside text.
 */
export function containsKeyword(text: string, keyword: string): boolean {
  const k = normalizeText(keyword)
  if (!k) return false
  const t = normalizeText(text)
  const left = WORD_CHAR.test(k[0]) ? '(?:^|[^\\p{L}\\p{N}_])' : ''
  const right = WORD_CHAR.test(k[k.length - 1]) ? '(?:$|[^\\p{L}\\p{N}_])' : ''
  return new RegExp(`${left}${escapeRegExp(k)}${right}`, 'u').test(t)
}

type MatchableRule = Pick<
  CommentAutomation,
  | 'post_scope'
  | 'post_ids'
  | 'match_mode'
  | 'keywords'
  | 'exclude_keywords'
  | 'include_replies'
>

export function ruleMatchesComment(rule: MatchableRule, comment: InboundComment): boolean {
  if (comment.parentCommentId && !rule.include_replies) return false
  if (rule.post_scope === 'specific') {
    if (!comment.postId || !(rule.post_ids ?? []).includes(comment.postId)) return false
  }
  if ((rule.exclude_keywords ?? []).some((k) => containsKeyword(comment.text, k))) return false
  if (rule.match_mode === 'keywords') {
    return (rule.keywords ?? []).some((k) => containsKeyword(comment.text, k))
  }
  return true
}

/**
 * The single rule that handles a comment. More specific rules win so a
 * catch-all "any post, any comment" rule never shadows a campaign:
 * specific posts before any post, keyword rules before any-comment
 * rules, then oldest first for a stable order.
 */
export function pickRule<T extends MatchableRule & { created_at: string }>(
  rules: T[],
  comment: InboundComment,
): T | null {
  const specificity = (r: T) =>
    (r.post_scope === 'specific' ? 2 : 0) + (r.match_mode === 'keywords' ? 1 : 0)
  const matches = rules
    .filter((r) => ruleMatchesComment(r, comment))
    .sort((a, b) => specificity(b) - specificity(a) || a.created_at.localeCompare(b.created_at))
  return matches[0] ?? null
}

/** Lock key for "once per user per post"; null when the commenter is unknown. */
export function dedupeKey(
  automationId: string,
  postId: string | null,
  commenterId: string | null,
): string | null {
  if (!commenterId) return null
  return `${automationId}:${postId ?? '-'}:${commenterId}`
}

// ------------------------------------------------------------
// Message composition
// ------------------------------------------------------------

export interface TemplateVars {
  username?: string | null
  name?: string | null
  first_name?: string | null
}

export function buildTemplateVars(input: {
  username?: string | null
  name?: string | null
}): TemplateVars {
  const username = input.username?.replace(/^@/, '') || null
  const name = input.name?.trim() || (username ? `@${username}` : null)
  const first = input.name?.trim().split(/\s+/)[0] || (username ? `@${username}` : null)
  return { username, name, first_name: first }
}

/**
 * Fill `{{username}}`, `{{name}}`, `{{first_name}}`. Unknown values
 * collapse to "there" for names ("Hey {{first_name}}!" → "Hey there!")
 * and to empty for the username, then whitespace is tidied.
 */
export function renderTemplate(text: string, vars: TemplateVars): string {
  return text
    .replace(/\{\{\s*(username|name|first_name)\s*\}\}/g, (_, key: keyof TemplateVars) => {
      const v = vars[key]
      if (v) return v
      return key === 'username' ? '' : 'there'
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function pickVariant(variants: string[], rng: () => number = Math.random): string | null {
  const usable = variants.map((v) => v.trim()).filter(Boolean)
  if (usable.length === 0) return null
  return usable[Math.min(usable.length - 1, Math.floor(rng() * usable.length))]
}

type DmRule = Pick<
  CommentAutomation,
  'dm_text' | 'dm_button_title' | 'link_text' | 'link_url'
>

/** The message sent after the button tap (or folded into the opening DM). */
export function composeLinkMessage(rule: DmRule, vars: TemplateVars): string {
  return [rule.link_text?.trim() ? renderTemplate(rule.link_text, vars) : null, rule.link_url?.trim() || null]
    .filter(Boolean)
    .join('\n\n')
}

/** Quick-reply payload prefix routing taps back to comment automations. */
export const TAP_PAYLOAD_PREFIX = 'CA1:'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function tapPayload(eventId: string): string {
  return `${TAP_PAYLOAD_PREFIX}${eventId}`
}

export function isCommentAutomationPayload(payload: string | null | undefined): boolean {
  return !!payload && payload.startsWith(TAP_PAYLOAD_PREFIX)
}

export function parseTapPayload(payload: string): string | null {
  if (!isCommentAutomationPayload(payload)) return null
  const id = payload.slice(TAP_PAYLOAD_PREFIX.length)
  return UUID_RE.test(id) ? id : null
}

export interface OpeningDm {
  text: string
  /** Present when the DM carries the "send me the link" button. */
  button: { title: string; payload: string } | null
}

/**
 * The private reply. With a button, the link waits for the tap (that
 * tap is a real message from the person, which opens the normal 24h
 * window — the main reason ManyChat-style flows use a button). Without
 * one, the link content is appended to the DM.
 */
export function composeOpeningDm(rule: DmRule, eventId: string, vars: TemplateVars): OpeningDm {
  const intro = rule.dm_text?.trim() ? renderTemplate(rule.dm_text, vars) : ''
  const buttonTitle = rule.dm_button_title?.trim()
  if (buttonTitle) {
    return { text: intro, button: { title: buttonTitle, payload: tapPayload(eventId) } }
  }
  const link = composeLinkMessage(rule, vars)
  return { text: [intro, link].filter(Boolean).join('\n\n'), button: null }
}

/** Fallback when Meta rejects the button: fold the link into the DM. */
export function composeOpeningDmWithoutButton(rule: DmRule, vars: TemplateVars): string {
  return composeOpeningDm({ ...rule, dm_button_title: null }, '', vars).text
}

// ------------------------------------------------------------
// Retry schedule
// ------------------------------------------------------------

/** Attempts (including the first) before a transient failure is final. */
export const MAX_ATTEMPTS = 5
const BACKOFF_MINUTES = [1, 5, 15, 60]

/** When to retry after `attempts` tries, or null when out of attempts. */
export function nextAttemptAt(attempts: number, now = Date.now()): Date | null {
  if (attempts >= MAX_ATTEMPTS) return null
  const minutes = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] ?? 1
  return new Date(now + minutes * 60_000)
}

/** Meta only allows a private reply within 7 days of the comment. */
export const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
