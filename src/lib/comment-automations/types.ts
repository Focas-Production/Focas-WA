// Client-safe types for comment automations (migration 054).

export type CommentChannel = 'instagram' | 'messenger'
export type PostScope = 'any' | 'specific'
export type MatchMode = 'any' | 'keywords'

export interface CommentAutomationPost {
  id: string
  caption: string | null
  media_type: string | null
  thumbnail_url: string | null
  permalink: string | null
  timestamp: string | null
}

/** The editable part of a rule — what the builder sends and validates. */
export interface CommentAutomationInput {
  name: string
  social_channel_id: string | null
  is_active: boolean
  post_scope: PostScope
  post_ids: string[]
  posts: CommentAutomationPost[]
  match_mode: MatchMode
  keywords: string[]
  exclude_keywords: string[]
  include_replies: boolean
  once_per_user: boolean
  public_reply_enabled: boolean
  public_replies: string[]
  dm_enabled: boolean
  dm_text: string | null
  dm_button_title: string | null
  link_text: string | null
  link_url: string | null
  require_follow: boolean
  follow_gate_text: string | null
  follow_gate_button: string | null
  tag_ids: string[]
}

export interface CommentAutomation extends CommentAutomationInput {
  id: string
  account_id: string
  created_by: string | null
  channel: CommentChannel
  channel_external_id: string
  comments_matched: number
  public_replies_sent: number
  dms_sent: number
  button_taps: number
  links_sent: number
  last_triggered_at: string | null
  created_at: string
  updated_at: string
}

export type CommentEventStatus =
  | 'processing'
  | 'retry'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'skipped'

export interface CommentAutomationEvent {
  id: string
  account_id: string
  automation_id: string | null
  social_channel_id: string | null
  channel: CommentChannel
  comment_id: string
  post_id: string | null
  parent_comment_id: string | null
  commenter_id: string | null
  commenter_username: string | null
  commenter_name: string | null
  comment_text: string | null
  dedupe_key: string | null
  status: CommentEventStatus
  skip_reason: string | null
  public_reply_id: string | null
  public_reply_error: string | null
  dm_message_id: string | null
  dm_error: string | null
  recipient_id: string | null
  contact_id: string | null
  conversation_id: string | null
  button_tapped_at: string | null
  follow_gate_hits: number
  link_sent_at: string | null
  attempts: number
  next_attempt_at: string | null
  created_at: string
  updated_at: string
}

/** Limits enforced by validation and mirrored in the builder UI. */
export const COMMENT_AUTOMATION_LIMITS = {
  nameMax: 120,
  keywordsMax: 50,
  keywordLengthMax: 60,
  publicRepliesMax: 10,
  publicReplyLengthMax: 1000,
  /** Instagram DM text limit. */
  dmTextMax: 1000,
  /** Messenger / Instagram quick-reply title limit. */
  buttonTitleMax: 20,
  urlMax: 2000,
  postsMax: 50,
  tagsMax: 20,
} as const

/** Placeholders supported in replies and DMs. */
export const COMMENT_AUTOMATION_VARIABLES = ['username', 'name', 'first_name'] as const

export function emptyCommentAutomationInput(): CommentAutomationInput {
  return {
    name: '',
    social_channel_id: null,
    is_active: false,
    post_scope: 'any',
    post_ids: [],
    posts: [],
    match_mode: 'keywords',
    keywords: [],
    exclude_keywords: [],
    include_replies: false,
    once_per_user: true,
    public_reply_enabled: true,
    public_replies: [],
    dm_enabled: true,
    dm_text: '',
    dm_button_title: '',
    link_text: '',
    link_url: '',
    require_follow: false,
    follow_gate_text: '',
    follow_gate_button: '',
    tag_ids: [],
  }
}
