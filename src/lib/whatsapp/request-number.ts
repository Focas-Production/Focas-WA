import type { SupabaseClient } from '@supabase/supabase-js'

import { isWindowOpen } from '@/lib/calls/permission'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendInteractiveObject } from '@/lib/whatsapp/meta-api'
import { recipientOf } from '@/lib/whatsapp/recipient'
import { SendMessageError } from '@/lib/whatsapp/send-message'

const MAX_TEXT = 1024

/**
 * Ask a customer who hides their number to share it. WhatsApp shows a button;
 * when they tap it the number arrives as a `contacts` message and the webhook
 * saves it on the contact.
 */
export async function requestPhoneNumber(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; text: unknown },
): Promise<void> {
  const { accountId, contactId } = args
  const text = typeof args.text === 'string' ? args.text.trim() : ''
  if (!text || text.length > MAX_TEXT) {
    throw new SendMessageError('bad_request', `Write a message of up to ${MAX_TEXT} characters`, 400)
  }

  const [{ data: contact }, { data: conversations }, { data: config }] = await Promise.all([
    db.from('contacts').select('*').eq('id', contactId).eq('account_id', accountId).maybeSingle(),
    db
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .eq('channel', 'whatsapp')
      .order('created_at')
      .limit(1),
    db.from('whatsapp_config').select('*').eq('account_id', accountId).maybeSingle(),
  ])
  if (!contact) throw new SendMessageError('not_found', 'Contact not found', 404)
  if (contact.phone) {
    throw new SendMessageError('bad_request', 'This contact already has a phone number', 409)
  }
  const recipient = recipientOf(contact)
  const conversationId = conversations?.[0]?.id as string | undefined
  if (!recipient || !conversationId) {
    throw new SendMessageError('not_found', 'This contact has no WhatsApp chat', 404)
  }
  if (!config) {
    throw new SendMessageError('whatsapp_not_configured', 'WhatsApp is not connected', 400)
  }
  if (!(await isWindowOpen(db, accountId, contactId))) {
    throw new SendMessageError(
      'session_expired',
      'The customer last wrote more than 24 hours ago. You can ask once they write again.',
      409,
    )
  }

  let messageId: string
  try {
    ;({ messageId } = await sendInteractiveObject({
      phoneNumberId: config.phone_number_id,
      accessToken: decrypt(config.access_token),
      to: recipient,
      interactive: {
        type: 'request_contact_info',
        body: { text },
        action: { name: 'request_contact_info' },
      },
    }))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error'
    throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502)
  }

  // Sent. A failure from here on must not make anyone send it again.
  const shown = `📱 ${text}`
  const { error } = await db.from('messages').insert({
    conversation_id: conversationId,
    sender_type: 'agent',
    content_type: 'text',
    content_text: shown,
    message_id: messageId,
    status: 'sent',
  })
  if (error) console.error('[request-number] sent but not saved to the chat:', error.message)
  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({ last_message_text: shown, last_message_at: now, updated_at: now })
    .eq('id', conversationId)
}
