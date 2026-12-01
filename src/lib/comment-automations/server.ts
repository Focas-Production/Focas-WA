// Server-side helpers shared by the /api/comment-automations routes.

import type { SupabaseClient } from '@supabase/supabase-js'

import type { CommentChannel } from './types'

export interface ChannelSummary {
  id: string
  channel: CommentChannel
  external_id: string
  page_id: string
  name: string | null
  username: string | null
  picture_url: string | null
  status: 'connected' | 'disconnected'
}

export const CHANNEL_SUMMARY_COLUMNS =
  'id, channel, external_id, page_id, name, username, picture_url, status'

/** A connected channel of the caller's account (RLS-scoped client). */
export async function loadAccountChannel(
  supabase: SupabaseClient,
  accountId: string,
  channelId: string,
): Promise<ChannelSummary | null> {
  const { data } = await supabase
    .from('social_channels')
    .select(CHANNEL_SUMMARY_COLUMNS)
    .eq('id', channelId)
    .eq('account_id', accountId)
    .maybeSingle()
  return (data as ChannelSummary | null) ?? null
}

/** Drop tag ids that don't belong to this account. */
export async function filterAccountTags(
  supabase: SupabaseClient,
  accountId: string,
  tagIds: string[],
): Promise<string[]> {
  if (tagIds.length === 0) return []
  const { data } = await supabase
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .in('id', tagIds)
  const valid = new Set((data ?? []).map((t: { id: string }) => t.id))
  return tagIds.filter((id) => valid.has(id))
}
