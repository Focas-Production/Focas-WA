// ============================================================
// Instagram / Messenger identity resolution.
//
// Maps a PSID / IGSID on a connected channel to a CRM contact and a
// per-channel conversation, creating either when missing. Shared by the
// social webhook (inbound DMs) and comment automations (commenters who
// get a private reply before they've ever DM'd).
//
// All service-role: callers are webhook / engine code paths.
// ============================================================

import { supabaseAdmin } from '@/lib/flows/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { fetchSocialProfile, type SocialChannelKind } from './graph-api'
import { rehostSocialMedia } from './media'
import { SOCIAL_CHANNEL_LABEL } from './send'

/** The `social_channels` columns the server-side paths need. */
export interface ChannelRow {
  id: string
  account_id: string
  created_by: string | null
  channel: SocialChannelKind
  external_id: string
  page_id: string
  /** Encrypted. */
  page_access_token: string
}

export const CHANNEL_ROW_COLUMNS =
  'id, account_id, created_by, channel, external_id, page_id, page_access_token'

export function idColumn(channel: SocialChannelKind) {
  return channel === 'instagram' ? 'instagram_igsid' : 'messenger_psid'
}

/** The account user inserts are attributed to (NOT NULL user_id FKs). */
export async function ownerUserId(row: ChannelRow): Promise<string | null> {
  if (row.created_by) return row.created_by
  const { data } = await supabaseAdmin()
    .from('accounts')
    .select('owner_user_id')
    .eq('id', row.account_id)
    .maybeSingle()
  return (data?.owner_user_id as string | undefined) ?? null
}

export async function findContact(row: ChannelRow, customerId: string) {
  const { data } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('account_id', row.account_id)
    .eq(idColumn(row.channel), customerId)
    .maybeSingle()
  return data
}

/** Placeholder name used when Meta withheld the profile. */
export function fallbackContactName(channel: SocialChannelKind) {
  return `${SOCIAL_CHANNEL_LABEL[channel]} user`
}

/**
 * Find or create the contact for a PSID / IGSID. `hints` lets a caller
 * that already knows the person's handle / name (e.g. from a comment
 * webhook) use it when Meta withholds the profile.
 */
export async function findOrCreateContact(
  row: ChannelRow,
  customerId: string,
  userId: string,
  hints: { username?: string | null; name?: string | null } = {},
) {
  const pageToken = decrypt(row.page_access_token)
  const lookupProfile = () =>
    fetchSocialProfile({
      channel: row.channel,
      userId: customerId,
      pageAccessToken: pageToken,
      pageId: row.page_id,
    })

  const existing = await findContact(row, customerId)
  if (existing) {
    // Created while Meta withheld the profile — try again for a real name.
    if (!existing.name || existing.name === fallbackContactName(row.channel)) {
      const retry = await lookupProfile()
      const name = retry.name || hints.name || (hints.username ? `@${hints.username}` : null)
      if (name) {
        await supabaseAdmin()
          .from('contacts')
          .update({ name, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
        existing.name = name
      }
    }
    return { contact: existing, wasCreated: false }
  }

  const profile = await lookupProfile()
  const avatarUrl = profile.pictureUrl
    ? await rehostSocialMedia(supabaseAdmin(), row.account_id, profile.pictureUrl, `avatar-${customerId}`)
    : null
  const username = profile.username ?? hints.username ?? null
  const fallbackName = hints.name || (username ? `@${username}` : fallbackContactName(row.channel))

  const { data: created, error } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: row.account_id,
      user_id: userId,
      // No phone on these channels; '' is excluded from phone dedup (022).
      phone: '',
      name: profile.name || fallbackName,
      avatar_url: avatarUrl,
      [idColumn(row.channel)]: customerId,
      instagram_username: row.channel === 'instagram' ? username : null,
    })
    .select()
    .single()

  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findContact(row, customerId)
      if (raced) return { contact: raced, wasCreated: false }
    }
    console.error('[social] contact create failed:', error)
    return null
  }
  return { contact: created, wasCreated: true }
}

export async function findConversation(row: ChannelRow, contactId: string) {
  const { data } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', row.account_id)
    .eq('contact_id', contactId)
    .eq('channel', row.channel)
    .order('created_at', { ascending: true })
    .limit(1)
  return data?.[0] ?? null
}

export async function findOrCreateConversation(row: ChannelRow, contactId: string, userId: string) {
  const existing = await findConversation(row, contactId)
  if (existing) {
    if (existing.social_channel_id !== row.id) {
      await supabaseAdmin()
        .from('conversations')
        .update({ social_channel_id: row.id })
        .eq('id', existing.id)
    }
    return { conversation: existing, created: false }
  }

  const { data: created, error } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: row.account_id,
      user_id: userId,
      contact_id: contactId,
      channel: row.channel,
      social_channel_id: row.id,
    })
    .select()
    .single()

  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findConversation(row, contactId)
      if (raced) return { conversation: raced, created: false }
    }
    console.error('[social] conversation create failed:', error)
    return null
  }
  return { conversation: created, created: true }
}
