import { NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { isValidE164, normalizePhone } from '@/lib/whatsapp/phone-utils'
import { isBsuid } from '@/lib/whatsapp/recipient'
import { findMessageIdByWamid } from '@/lib/whatsapp/wamid'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import {
  applyNumberChange,
  findWhatsAppContact,
  rememberUserId,
  resolveWhatsAppContact,
} from '@/lib/contacts/whatsapp-identity'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { stopSequencesOnReply } from '@/lib/sequences/engine'
import { reopenClosedChat, runDefaultActions } from '@/lib/automations/default-replies'
import { recordReply } from '@/lib/forms/store'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchInboundToTriage } from '@/lib/triage/dispatch'
import { triageInputFor } from '@/lib/triage/inbound'
import { describePermissionReply, type CallPermissionReply } from '@/lib/calls/permission'
import { handleCallsWebhook, type CallsWebhookValue } from '@/lib/calls/webhook'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  buildOrderSummary,
  captureAndResolveOrderProducts,
} from '@/lib/whatsapp/order-products'
import { refundTemplateCharge, refundBroadcastMessage } from '@/lib/wallet/wallet'
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

interface WhatsAppMessage {
  id: string
  /** Missing when the customer hides their number behind a username. */
  from?: string
  /** Business-scoped user id (BSUID): the customer, number shown or not. */
  from_user_id?: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /** Set when the customer deletes a message (coexistence numbers only). */
  revoke?: { original_message_id: string }
  /** Set when the sender edits a message; `message` is the new content. */
  edit?: MessageEdit
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply' | 'call_permission_reply' | 'nfm_reply'
    /** A filled-in WhatsApp Flow. */
    nfm_reply?: { name?: string; body?: string; response_json?: string }
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
    /** The customer's answer when we asked to call them. */
    call_permission_reply?: CallPermissionReply
  }
  /**
   * Set when the customer taps a quick-reply button on a TEMPLATE message.
   * Distinct from `interactive` (which covers buttons/lists on interactive
   * messages): Meta delivers template taps as type 'button'. `payload` is
   * the developer-defined payload on the template button; `text` is the
   * visible label.
   */
  button?: { payload?: string; text?: string }
  /**
   * Set when the customer sends a cart from a product catalog (message
   * type 'order'). `item_price` is in currency UNITS (1.00 = ₹1), not
   * subunits. Coexistence numbers receive these but can't take WhatsApp
   * Pay, so processMessage relays the structured cart out via the
   * `order.received` webhook for an external server to collect payment
   * (e.g. by sending a Razorpay payment link).
   */
  order?: {
    catalog_id?: string
    text?: string
    product_items?: Array<{
      product_retailer_id?: string
      quantity?: number
      item_price?: number
      currency?: string
    }>
  }
  /** The customer changed their number, and with it their BSUID. */
  system?: {
    type?: string
    body?: string
    /** The new number; missing when they hide it. */
    wa_id?: string
    user_id?: string
    previous_user_id?: string
  }
  /** Contact cards, or the customer's own number after we asked for it. */
  contacts?: Array<{
    origin?: string
    name?: { formatted_name?: string }
    phones?: Array<{ phone?: string; wa_id?: string }>
  }>
  /** The ad behind a chat that started from "click to WhatsApp". */
  referral?: Record<string, unknown>
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
}

interface MessageEdit {
  original_message_id?: string
  message?: {
    type?: string
    text?: { body?: string }
    image?: { caption?: string }
    video?: { caption?: string }
    document?: { caption?: string }
  }
}

interface WebhookContact {
  profile?: { name?: string; username?: string }
  wa_id?: string
  /** Business-scoped user id (BSUID). */
  user_id?: string
}

interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: WebhookContact[]
      messages?: WhatsAppMessage[]
      statuses?: Array<{
        id: string
        status: string
        timestamp: string
        /** Missing when the message went to a BSUID and the number is hidden. */
        recipient_id?: string
        recipient_user_id?: string
        /** Present on `failed` statuses — Meta's reason for the failure. */
        errors?: Array<{
          code?: number
          title?: string
          message?: string
          error_data?: { details?: string }
        }>
      }>
    }
    field: string
  }>
}

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // Fetch all whatsapp configs to check verify tokens
    const { data: configs, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, verify_token')

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (decrypt(config.verify_token) === verifyToken) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const rawBody = await request.text()
  const signature = request.headers.get('x-hub-signature-256')

  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    // 401 (not 200) — we want Meta's delivery dashboard to show failures
    // loudly if a misconfiguration causes signatures to stop matching,
    // rather than silently eating events.
    console.warn('[webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Process AFTER the response so we ack Meta within their ~20s timeout
  // (a slow ack triggers Meta retries + duplicate inserts), while still
  // guaranteeing the work runs to completion.
  //
  // This MUST use `after()` rather than a detached `processWebhook(body)`
  // promise: on serverless platforms (we run on Vercel) the function can
  // be frozen or terminated the moment the response is sent, so a floating
  // promise's DB writes are not guaranteed to finish. That dropped a
  // non-deterministic *subset* of inbound messages — contacts/conversations
  // were created but the message insert never landed, leaving conversations
  // that show in the inbox with an empty thread, and no logs to explain it
  // (see issue #301). `after()` hands the callback to the runtime, which
  // keeps the function alive until it resolves (within the route's
  // maxDuration).
  after(async () => {
    try {
      await processWebhook(body)
    } catch (error) {
      console.error('Error processing webhook:', error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}

async function processWebhook(body: { entry?: WhatsAppWebhookEntry[] }) {
  if (!body.entry) return

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      // Template-lifecycle events (status / quality / components
      // updates from Meta) come in on a different change.field and
      // have a different value shape — route them through the
      // dedicated handler. Skip the messaging branches below so we
      // don't try to read message-shaped fields off a template event.
      if (isTemplateWebhookField(change.field)) {
        await handleTemplateWebhookChange(
          { field: change.field, value: change.value as unknown },
          supabaseAdmin(),
        )
        continue
      }

      // Coexistence (WhatsApp Business app + Cloud API on one number):
      // messages the business sends FROM THE PHONE APP arrive as
      // `smb_message_echoes` — mirror them into the inbox as agent
      // messages so the thread shows both sides. `history` (past chats)
      // and `smb_app_state_sync` (address book) only arrive after we
      // request them via /smb_app_data (see coexistence-sync.ts).
      if (change.field === 'smb_message_echoes') {
        await handleSmbMessageEchoes(change.value as unknown as SmbEchoValue)
        continue
      }
      if (change.field === 'history') {
        await handleHistorySync(change.value as unknown as HistoryValue)
        continue
      }
      if (change.field === 'smb_app_state_sync') {
        await handleSmbAppStateSync(change.value as unknown as SmbStateSyncValue)
        continue
      }

      // Voice calls. Isolated so a failure never drops messages that
      // share the same delivery.
      if (change.field === 'calls') {
        try {
          await handleCallsWebhook(
            supabaseAdmin(),
            change.value as unknown as CallsWebhookValue,
          )
        } catch (error) {
          console.error('[webhook] calls handler failed:', error)
        }
        continue
      }

      const value = change.value

      // Handle status updates
      if (value.statuses) {
        for (const status of value.statuses) {
          await handleStatusUpdate(status, value.metadata?.phone_number_id)
        }
        await rememberRecipients(value.statuses, value.metadata?.phone_number_id)
      }

      // Handle incoming messages. `contacts` is checked per message
      // below: history media follow-ups (see fillHistoryMediaPlaceholder)
      // can arrive without it.
      if (!value.messages) continue

      const phoneNumberId = value.metadata.phone_number_id

      // Find user's config by phone_number_id. `.single()` returns
      // PGRST116 for both 0 rows AND ≥2 rows — distinguish them so
      // operators see the real cause in logs. ≥2 rows shouldn't happen
      // post-migration 013 (UNIQUE constraint), but a row created
      // before the constraint, or a race, would still surface here.
      const { data: configRows, error: configError } = await supabaseAdmin()
        .from('whatsapp_config')
        .select('*')
        .eq('phone_number_id', phoneNumberId)

      if (configError) {
        console.error(
          'Error fetching whatsapp_config for phone_number_id:',
          phoneNumberId,
          configError
        )
        continue
      }

      if (!configRows || configRows.length === 0) {
        console.error('No config found for phone_number_id:', phoneNumberId)
        continue
      }

      if (configRows.length > 1) {
        console.error(
          `Multiple configs (${configRows.length}) found for phone_number_id:`,
          phoneNumberId,
          '— inbound message dropped. Resolve duplicates so each number maps to a single account.',
          'Account owners:',
          configRows.map((r: { account_id: string; user_id: string }) => `${r.account_id} (admin ${r.user_id})`)
        )
        continue
      }

      const config = configRows[0]

      const decryptedAccessToken = decrypt(config.access_token)

      for (let i = 0; i < value.messages.length; i++) {
        const message = value.messages[i]

        // Already stored — a Meta redelivery, or the media for a history
        // placeholder (filled in place). Either way it must not be
        // re-processed: that would duplicate the bubble and re-fire
        // automations / AI replies.
        if (await fillHistoryMediaPlaceholder(message, decryptedAccessToken)) {
          continue
        }

        const contact =
          value.contacts?.find((c) =>
            message.from_user_id
              ? c.user_id === message.from_user_id
              : c.wa_id && c.wa_id === message.from
          ) ??
          value.contacts?.[i] ??
          value.contacts?.[0]

        if (message.type === 'system') {
          await handleSystemMessage(message, config.account_id, config.user_id)
          continue
        }
        if (!contact) continue

        await processMessage(
          message,
          contact,
          // Tenancy — drives every contact / conversation lookup
          // and the engines' active-row dispatch.
          config.account_id,
          // Audit / sender-of-record — used as the user_id on row
          // inserts that need it for NOT NULL FK compliance. Always
          // the admin who saved the WhatsApp config.
          config.user_id,
          decryptedAccessToken
        )
      }
    }
  }
}

// The happy-path status ladder — pending → sent → delivered → read →
// replied. Webhook replays must never regress a recipient back down
// this ladder.
//
// `failed` is NOT on this ladder. It's a terminal side branch that is
// only valid from the early states (pending / sent) — once Meta has
// delivered or the user has read or replied, a later "failed" status
// event is a bug in Meta's pipeline or a spoof attempt and must be
// ignored.
const RECIPIENT_STATUS_LADDER = [
  'pending',
  'sent',
  'delivered',
  'read',
  'replied',
] as const

function ladderLevel(s: string): number {
  const idx = (RECIPIENT_STATUS_LADDER as readonly string[]).indexOf(s)
  return idx < 0 ? -1 : idx
}

/**
 * Can a recipient transition from `current` to `incoming`?
 *   - Along the ladder, only forward moves are allowed.
 *   - `failed` is accepted only from `pending` or `sent`; it's refused
 *     once the recipient has reached any of the success states.
 */
function isValidStatusTransition(current: string, incoming: string): boolean {
  if (incoming === 'failed') {
    return current === 'pending' || current === 'sent'
  }
  if (current === 'failed') {
    return false // failed is terminal
  }
  const ci = ladderLevel(current)
  const ii = ladderLevel(incoming)
  if (ii < 0) return false // unknown incoming status
  if (ci < 0) return true // unknown current — accept anything on the ladder
  return ii > ci
}

/**
 * Same rule for `messages`, as the states each status may replace. Meta can
 * send statuses late or out of order: "delivered" must not undo "read", nor
 * "sent" hide "failed".
 */
const MESSAGE_STATUS_AFTER: Record<string, string[]> = {
  sent: ['sending', 'sent'],
  delivered: ['sending', 'sent', 'delivered'],
  read: ['sending', 'sent', 'delivered', 'read'],
  failed: ['sending', 'sent', 'failed'],
}

/** Flatten Meta's status `errors` array into one readable line, e.g.
 *  "131042 Payment issue: Ensure a valid payment method is set up". */
function statusErrorText(
  errors?: Array<{
    code?: number
    title?: string
    message?: string
    error_data?: { details?: string }
  }>,
): string | null {
  if (!errors || errors.length === 0) return null
  const parts = errors.map((e) => {
    const label = [e.code, e.title || e.message].filter(Boolean).join(' ')
    const details = e.error_data?.details
    return details ? `${label}: ${details}` : label
  })
  return parts.filter(Boolean).join('; ').slice(0, 500) || null
}

async function handleStatusUpdate(status: {
  id: string
  status: string
  timestamp: string
  recipient_id?: string
  recipient_user_id?: string
  errors?: Array<{
    code?: number
    title?: string
    message?: string
    error_data?: { details?: string }
  }>
}, phoneNumberId?: string) {
  // 0) Wallet: a `failed` delivery status reverses the send-time
  //    charge (charge-on-send, refund-on-failure). This covers
  //    SINGLE sends (inbox/automation), whose debit is keyed by
  //    wamid. Broadcast messages sit inside a campaign-level debit —
  //    they're refunded below, once the recipient row identifies the
  //    broadcast. Both paths are idempotent per wamid; session
  //    messages were never charged and no-op.
  if (status.status === 'failed') {
    await refundTemplateCharge(status.id, 'delivery failed')
  }

  // 1) Mirror onto messages, forward only — Meta's status values
  //    already match the CHECK constraint on messages.status. No
  //    `.select()`: message_id is NOT unique (migration 009 — Meta ids
  //    repeat across numbers), so this updates 0..N rows and must not
  //    assume a single row.
  //    A `failed` status also stores Meta's reason (migration 046) so
  //    the inbox can show why, not just a red icon.
  const msgUpdate: Record<string, unknown> = { status: status.status }
  if (status.status === 'failed') {
    msgUpdate.error_message =
      statusErrorText(status.errors) ?? 'Delivery failed (no reason given by Meta)'
  }
  const { data: updatedRows, error: msgErr } = await supabaseAdmin()
    .from('messages')
    .update(msgUpdate)
    .eq('message_id', status.id)
    .in('status', MESSAGE_STATUS_AFTER[status.status] ?? [])
    .select('id')

  if (msgErr) {
    console.error('Error updating message status:', msgErr)
  } else if (!updatedRows?.length && phoneNumberId) {
    // A message sent from the phone app is stored under its echo id,
    // which differs from the id its statuses carry (see wamid.ts).
    await updateEchoMessageStatus(status, phoneNumberId, msgUpdate)
  }

  // Webhook fan-out for this status change happens at the END of this
  // handler (after the broadcast mirror below), so a slow subscriber
  // endpoint can't delay the broadcast_recipients update.

  // 2) Mirror onto broadcast_recipients via whatsapp_message_id
  //    (added in migration 003). The aggregate trigger on
  //    broadcast_recipients re-derives the parent broadcast's
  //    sent/delivered/read/failed counts automatically.
  const tsIso = new Date(parseInt(status.timestamp) * 1000).toISOString()

  const { data: recipient, error: recFetchErr } = await supabaseAdmin()
    .from('broadcast_recipients')
    .select('id, status, broadcast_id')
    .eq('whatsapp_message_id', status.id)
    .maybeSingle()

  if (recFetchErr) {
    console.error('Error fetching broadcast recipient:', recFetchErr)
  } else if (
    recipient &&
    // Guard transitions — forward-only on the success ladder, and
    // `failed` only from pre-delivered states.
    isValidStatusTransition(recipient.status, status.status)
  ) {
    const update: Record<string, unknown> = { status: status.status }
    if (status.status === 'sent' && !('sent_at' in update)) update.sent_at = tsIso
    if (status.status === 'delivered') update.delivered_at = tsIso
    if (status.status === 'read') update.read_at = tsIso
    // A failed status carries Meta's reason (e.g. "131042 Payment
    // issue: …") — persist it so the broadcast detail page can show
    // WHY instead of a bare "Failed".
    if (status.status === 'failed') {
      update.error_message =
        statusErrorText(status.errors) ?? 'Delivery failed (no reason given by Meta)'
    }

    const { error: recUpdateErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update(update)
      .eq('id', recipient.id)

    if (recUpdateErr) {
      console.error('Error updating broadcast recipient status:', recUpdateErr)
    }

    // Wallet: this message was paid inside its campaign's single
    // debit — refund its share now that delivery failed. Keyed by
    // wamid, idempotent, disjoint from the campaign settle (which
    // only covers never-sent recipients).
    if (status.status === 'failed' && recipient.broadcast_id) {
      await refundBroadcastMessage(recipient.broadcast_id as string, status.id)
    }
  }

  // 3) Webhook fan-out for messages we store (inbox / API sends).
  //    Runs last so a slow subscriber can't delay the mirrors above.
  //    Bounded to one row (message_id isn't unique) purely to resolve
  //    the owning account for delivery.
  const { data: msgRow } = await supabaseAdmin()
    .from('messages')
    .select('conversation_id, template_name, conversations(account_id)')
    .eq('message_id', status.id)
    .limit(1)
    .maybeSingle()

  if (msgRow) {
    const conv = msgRow.conversations as { account_id: string } | null
    const accountId = conv?.account_id
    if (accountId) {
      await dispatchWebhookEvent(
        supabaseAdmin(),
        accountId,
        'message.status_updated',
        {
          whatsapp_message_id: status.id,
          conversation_id: msgRow.conversation_id,
          status: status.status,
        }
      )

      // WATI-parity extra: a template that Meta could not deliver also
      // fires its own failure event, with the reason attached.
      if (status.status === 'failed' && msgRow.template_name) {
        await dispatchWebhookEvent(
          supabaseAdmin(),
          accountId,
          'template.message.failed',
          {
            whatsapp_message_id: status.id,
            conversation_id: msgRow.conversation_id,
            template_name: msgRow.template_name,
            error:
              statusErrorText(status.errors) ??
              'Delivery failed (no reason given by Meta)',
          }
        )
      }
    }
  }
}

/**
 * If an inbound message's sender is on a still-unreplied
 * broadcast_recipients row, flip it to `replied` so the reply count
 * advances on the parent broadcast.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    // Most recent outbound broadcast in this account that hasn't
    // been replied to yet. Account-scoped so a shared inbox reply
    // marks the broadcast as replied regardless of which teammate
    // sent it.
    const { data: recs, error } = await supabaseAdmin()
      .from('broadcast_recipients')
      .select('id, status, broadcast_id, broadcasts!inner(account_id)')
      .eq('contact_id', contactId)
      .eq('broadcasts.account_id', accountId)
      .in('status', ['sent', 'delivered', 'read'])
      .order('created_at', { ascending: false })
      .limit(1)

    if (error || !recs || recs.length === 0) return

    const row = recs[0]
    const { error: updErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update({ status: 'replied', replied_at: new Date().toISOString() })
      .eq('id', row.id)

    if (updErr) {
      console.error('Error marking broadcast recipient replied:', updErr)
    }
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Learn the BSUID of customers we message by phone number: once they hide
 * the number, only the BSUID tells who is writing. Delivered messages only,
 * so a campaign asks once per customer.
 */
async function rememberRecipients(
  statuses: Array<{ status: string; recipient_id?: string; recipient_user_id?: string }>,
  phoneNumberId: string | undefined
) {
  const known = statuses.filter(
    (s) => s.status === 'delivered' && s.recipient_id && isBsuid(s.recipient_user_id)
  )
  if (known.length === 0 || !phoneNumberId) return
  const config = await resolveUniqueConfig(phoneNumberId, 'statuses')
  if (!config) return
  for (const s of known) {
    await rememberUserId(supabaseAdmin(), {
      accountId: config.account_id,
      phone: s.recipient_id!,
      userId: s.recipient_user_id!,
    })
  }
}

/**
 * System messages aren't written by the customer: nothing is stored in the
 * chat and no bot answers. A changed number is moved to the contact.
 */
async function handleSystemMessage(
  message: WhatsAppMessage,
  accountId: string,
  ownerUserId: string
) {
  const system = message.system
  if (system?.type !== 'user_changed_number' && system?.type !== 'user_changed_user_id') return
  await applyNumberChange(supabaseAdmin(), {
    accountId,
    ownerUserId,
    change: {
      oldPhone: message.from,
      oldUserId: system.previous_user_id,
      newPhone: system.wa_id,
      newUserId: system.user_id,
    },
  })
}

/**
 * Status fallback for a message no row is stored under by exact id.
 * Resolves the recipient's conversation, then matches on the inner
 * message key. Only runs for unmatched statuses, which are rare.
 */
async function updateEchoMessageStatus(
  status: {
    id: string
    status: string
    recipient_id?: string
    recipient_user_id?: string
  },
  phoneNumberId: string,
  msgUpdate: Record<string, unknown>
) {
  if (!status.recipient_id && !status.recipient_user_id) return
  const config = await resolveUniqueConfig(phoneNumberId, 'statuses')
  if (!config) return

  const contact = await findWhatsAppContact(supabaseAdmin(), {
    accountId: config.account_id,
    identity: { phone: status.recipient_id, userId: status.recipient_user_id },
  })
  if (!contact) return

  // Same canonical conversation findOrCreateConversation resolves to.
  const { data: conv } = await supabaseAdmin()
    .from('conversations')
    .select('id')
    .eq('account_id', config.account_id)
    .eq('contact_id', contact.id)
    .eq('channel', 'whatsapp')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (!conv) return

  const messageId = await findMessageIdByWamid(supabaseAdmin(), status.id, conv.id)
  if (!messageId) return

  const { error } = await supabaseAdmin()
    .from('messages')
    .update(msgUpdate)
    .eq('id', messageId)
    .in('status', MESSAGE_STATUS_AFTER[status.status] ?? [])
  if (error) {
    console.error('[webhook] echo status update failed:', error.message)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 * Also matches a phone-app message stored under its echo id (see wamid.ts).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  return findMessageIdByWamid(supabaseAdmin(), metaId, conversationId)
}

/**
 * A message deleted on WhatsApp ("Delete for everyone"). Stamps
 * deleted_at on the original instead of storing the revoke as a bubble;
 * the inbox keeps showing the content with a "Deleted" label.
 */
async function handleRevoke(
  originalMetaId: string | undefined,
  conversationId: string
) {
  if (!originalMetaId) return

  const targetInternalId = await lookupInternalIdByMetaId(
    originalMetaId,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] revoke target message not found; skipping',
      originalMetaId
    )
    return
  }

  const { error } = await supabaseAdmin()
    .from('messages')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', targetInternalId)
  if (error) {
    console.error('[webhook] revoke update failed:', error.message)
  }
}

/**
 * A message edited on WhatsApp. Rewrites the original's text (or media
 * caption) and stamps edited_at instead of storing the edit as its own
 * "[edit]" bubble; the inbox labels it "Edited".
 */
async function handleEdit(edit: MessageEdit | undefined, conversationId: string) {
  if (!edit?.original_message_id) return
  const m = edit.message
  const newText =
    m?.text?.body ?? m?.image?.caption ?? m?.video?.caption ?? m?.document?.caption
  if (newText === undefined) return

  const targetInternalId = await lookupInternalIdByMetaId(
    edit.original_message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] edit target message not found; skipping',
      edit.original_message_id
    )
    return
  }

  const { data: target, error } = await supabaseAdmin()
    .from('messages')
    .update({ content_text: newText, edited_at: new Date().toISOString() })
    .eq('id', targetInternalId)
    .select('created_at')
    .single()
  if (error) {
    console.error('[webhook] edit update failed:', error.message)
    return
  }

  // Refresh the conversation preview only if the edited message is the
  // latest one — otherwise the preview shows a newer message.
  const { data: newer } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .gt('created_at', target.created_at)
    .limit(1)
    .maybeSingle()
  if (!newer) {
    await supabaseAdmin()
      .from('conversations')
      .update({ last_message_text: newText })
      .eq('id', conversationId)
  }
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

/**
 * Coexistence echo shape. Each echo is a message the business sent
 * from the WhatsApp Business app on the phone; `to` is the customer.
 */
interface SmbEchoValue {
  metadata?: { phone_number_id?: string }
  contacts?: WebhookContact[]
  message_echoes?: Array<{
    id: string
    from?: string
    /** Missing when the customer hides their number. */
    to?: string
    to_user_id?: string
    timestamp?: string
    type?: string
    text?: { body?: string }
    image?: { id?: string; mime_type?: string; caption?: string }
    video?: { id?: string; mime_type?: string; caption?: string }
    document?: { id?: string; mime_type?: string; caption?: string; filename?: string }
    audio?: { id?: string; mime_type?: string }
    sticker?: { id?: string; mime_type?: string }
    reaction?: { message_id?: string; emoji?: string }
    revoke?: { original_message_id?: string }
    edit?: MessageEdit
  }>
}

const ECHO_MEDIA_TYPES = new Set(['image', 'video', 'document', 'audio', 'sticker'])
type EchoMediaType = 'image' | 'video' | 'document' | 'audio' | 'sticker'

/**
 * Mirror phone-app-sent messages into the inbox as agent messages.
 *
 * Media is stored like inbound media — a proxy URL for the Meta media
 * id, fetched when viewed (Meta keeps webhook media for 7 days). If Meta
 * won't verify the id, it falls back to a text summary (`[video] caption`).
 * Dedupes on the Meta message id — a message sent via wacrm itself may
 * also echo back, and must not appear twice.
 */
async function handleSmbMessageEchoes(value: SmbEchoValue) {
  const phoneNumberId = value.metadata?.phone_number_id
  const echoes = value.message_echoes
  if (!phoneNumberId || !echoes?.length) return

  const config = await resolveUniqueConfig(phoneNumberId, 'smb_message_echoes')
  if (!config) return
  // Decrypted on the first media echo only.
  let accessToken: string | undefined

  for (const echo of echoes) {
    if (!echo.id || (!echo.to && !echo.to_user_id)) continue

    // Skip echoes of messages we sent ourselves (already stored).
    const { data: existing } = await supabaseAdmin()
      .from('messages')
      .select('id')
      .eq('message_id', echo.id)
      .limit(1)
      .maybeSingle()
    if (existing) continue

    // No name: keeps the contact's own name; a new contact falls back to
    // the username or number until the customer writes.
    const contactOutcome = await resolveWhatsAppContact(supabaseAdmin(), {
      accountId: config.account_id,
      ownerUserId: config.user_id,
      identity: {
        phone: echo.to,
        userId: echo.to_user_id,
        username: echo.to_user_id
          ? value.contacts?.find((c) => c.user_id === echo.to_user_id)?.profile?.username
          : null,
      },
    })
    if (!contactOutcome) continue

    const convResult = await findOrCreateConversation(
      config.account_id,
      config.user_id,
      contactOutcome.contact.id
    )
    if (!convResult) continue

    // Reactions aren't messages (see handleReaction) — attach to the
    // target message as the account owner's agent reaction instead of
    // inserting a "[reaction]" bubble.
    if (echo.type === 'reaction') {
      await handleEchoReaction(
        echo.reaction,
        convResult.conversation.id,
        config.user_id
      )
      continue
    }

    // A message the business deleted from the phone app.
    if (echo.type === 'revoke') {
      await handleRevoke(
        echo.revoke?.original_message_id,
        convResult.conversation.id
      )
      continue
    }

    // A message the business edited from the phone app.
    if (echo.type === 'edit') {
      await handleEdit(echo.edit, convResult.conversation.id)
      continue
    }

    // Media goes through the same path as inbound media: store the
    // proxy URL for its Meta media id so the bubble can play it.
    let contentType = 'text'
    let contentText: string | null = null
    let mediaUrl: string | null = null
    const media = echo.type ? ECHO_MEDIA_TYPES.has(echo.type) : false
    if (media && echo[echo.type as EchoMediaType]?.id) {
      accessToken ??= decrypt(config.access_token)
      const parsed = await parseMessageContent(
        echo as unknown as WhatsAppMessage,
        accessToken
      )
      if (parsed.mediaUrl) {
        contentType = toStoredContentType(echo.type!)
        contentText = parsed.contentText
        mediaUrl = parsed.mediaUrl
      }
    }

    // Text, and media Meta wouldn't hand over, are summarized as text.
    if (!mediaUrl) {
      switch (echo.type) {
        case 'text':
          contentText = echo.text?.body || ''
          break
        case 'image':
          contentText = `[image]${echo.image?.caption ? ' ' + echo.image.caption : ''}`
          break
        case 'video':
          contentText = `[video]${echo.video?.caption ? ' ' + echo.video.caption : ''}`
          break
        case 'document':
          contentText = `[document]${
            echo.document?.filename ? ' ' + echo.document.filename : ''
          }`
          break
        case 'audio':
          contentText = '[audio]'
          break
        default:
          contentText = `[${echo.type || 'message'}]`
      }
      if (!contentText) continue
    }

    const { error: insertError } = await supabaseAdmin()
      .from('messages')
      .insert({
        conversation_id: convResult.conversation.id,
        sender_type: 'agent',
        content_type: contentType,
        content_text: contentText,
        media_url: mediaUrl,
        message_id: echo.id,
        status: 'sent',
      })
    if (insertError) {
      console.error('[webhook] smb echo insert failed:', insertError)
      continue
    }

    await supabaseAdmin()
      .from('conversations')
      .update({
        last_message_text: contentText || `[${echo.type}]`,
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', convResult.conversation.id)
  }
}

/**
 * A reaction the business made from the phone app. Stored as an agent
 * reaction attributed to the account owner (the phone has no per-agent
 * identity); an empty emoji removes it.
 */
async function handleEchoReaction(
  reaction: { message_id?: string; emoji?: string } | undefined,
  conversationId: string,
  ownerUserId: string
) {
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] echo reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'agent')
      .eq('actor_id', ownerUserId)
    if (delError) {
      console.error('[webhook] echo reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'agent',
        actor_id: ownerUserId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] echo reaction upsert failed:', upsertError.message)
  }
}

/**
 * The single whatsapp_config row for a phone number, or null (logged)
 * when there are 0 or ≥2 — see the inbound-messages lookup in
 * processWebhook for why ≥2 can still happen.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function resolveUniqueConfig(phoneNumberId: string, field: string): Promise<any | null> {
  const { data: configRows, error: configError } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('*')
    .eq('phone_number_id', phoneNumberId)

  if (configError || !configRows || configRows.length !== 1) {
    console.error(
      `[webhook] ${field}: no unique config for phone_number_id:`,
      phoneNumberId
    )
    return null
  }
  return configRows[0]
}

/**
 * Body stored for a history message whose media Meta sends later. The
 * follow-up arrives on the `messages` field with the SAME message id
 * and fillHistoryMediaPlaceholder swaps the real media in.
 */
const HISTORY_MEDIA_PLACEHOLDER = '[media]'

/**
 * Coexistence chat-history shape (`history` field). Sent in chunks after
 * we request it via /smb_app_data; each thread is one customer, and
 * each message is from either side — `from` tells which.
 */
interface HistoryMessage extends Omit<WhatsAppMessage, 'from'> {
  from?: string
  to?: string
  history_context?: { status?: string }
}

interface HistoryThread {
  /** The customer's number; missing when they hide it. */
  id?: string
  context?: { wa_id?: string; user_id?: string; username?: string }
  messages?: HistoryMessage[]
}

interface HistoryValue {
  metadata?: { display_phone_number?: string; phone_number_id?: string }
  history?: Array<{
    metadata?: { phase?: number; chunk_order?: number; progress?: number }
    threads?: HistoryThread[]
    /** Present instead of threads when the business declined sharing. */
    errors?: Array<{ code?: number; title?: string; message?: string }>
  }>
}

// history_context.status → messages.status (CHECK: sending, sent,
// delivered, read, failed). PLAYED is a listened-to voice note.
const HISTORY_STATUS_MAP: Record<string, string> = {
  PENDING: 'sending',
  SENT: 'sent',
  DELIVERED: 'delivered',
  READ: 'read',
  PLAYED: 'read',
  ERROR: 'failed',
}

/**
 * Import coexistence chat history into the inbox.
 *
 * Unlike processMessage, this is a backfill: rows keep their original
 * timestamps, unread counts are left alone, and no automations, flows,
 * AI replies or public webhooks fire — none of these are new messages.
 * Deduped on the Meta message id, so re-delivered chunks and messages
 * that already reached the inbox live are skipped.
 */
async function handleHistorySync(value: HistoryValue) {
  const phoneNumberId = value.metadata?.phone_number_id
  if (!phoneNumberId || !value.history?.length) return

  const config = await resolveUniqueConfig(phoneNumberId, 'history')
  if (!config) return

  let accessToken: string
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    console.error('[webhook] history: stored access token cannot be decrypted')
    return
  }

  for (const chunk of value.history) {
    if (chunk.errors?.length) {
      console.warn(
        '[webhook] history sync not shared:',
        chunk.errors.map((e) => `${e.code}: ${e.message ?? e.title}`).join('; ')
      )
      continue
    }
    console.log(
      `[webhook] history chunk phase=${chunk.metadata?.phase} ` +
        `order=${chunk.metadata?.chunk_order} progress=${chunk.metadata?.progress}% ` +
        `threads=${chunk.threads?.length ?? 0}`
    )
    for (const thread of chunk.threads ?? []) {
      try {
        await importHistoryThread(thread, config, accessToken)
      } catch (err) {
        // One bad thread must not abort the rest of the chunk.
        console.error('[webhook] history thread import failed:', thread.id, err)
      }
    }
  }
}

async function importHistoryThread(
  thread: HistoryThread,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: any,
  accessToken: string
) {
  const messages = (thread.messages ?? []).filter(
    // Reactions aren't messages (see handleReaction); without the
    // reactor's side we can't attribute them reliably, so skip.
    // Revokes and edits likewise carry no message of their own.
    (m) =>
      m.id &&
      m.timestamp &&
      m.type !== 'reaction' &&
      m.type !== 'revoke' &&
      m.type !== 'edit'
  )
  const customerUserId = thread.context?.user_id
  // Never read a BSUID in `id` as a phone number.
  const customerPhone = normalizePhone(
    (isBsuid(thread.id) ? '' : thread.id) || thread.context?.wa_id || ''
  )
  if ((!customerPhone && !customerUserId) || messages.length === 0) return

  // Empty name: keeps an existing contact's name, and a new contact
  // falls back to the phone (history carries no profile names; the
  // address-book sync or the next inbound fills it in).
  const contactOutcome = await resolveWhatsAppContact(supabaseAdmin(), {
    accountId: config.account_id,
    ownerUserId: config.user_id,
    identity: {
      phone: customerPhone,
      userId: customerUserId,
      username: thread.context?.username,
    },
  })
  if (!contactOutcome) return
  const convResult = await findOrCreateConversation(
    config.account_id,
    config.user_id,
    contactOutcome.contact.id
  )
  if (!convResult) return
  const conversation = convResult.conversation

  // Dedup against everything already stored, in id batches small enough
  // for the PostgREST URL.
  const storedIds = new Set<string>()
  const ids = messages.map((m) => m.id)
  for (let i = 0; i < ids.length; i += 100) {
    const { data: existing } = await supabaseAdmin()
      .from('messages')
      .select('message_id')
      .in('message_id', ids.slice(i, i + 100))
    for (const row of existing ?? []) storedIds.add(row.message_id)
  }

  const rows = []
  let newest: { at: number; text: string } | null = null
  for (const message of messages) {
    if (storedIds.has(message.id)) continue
    storedIds.add(message.id) // same id twice within one chunk

    const fromCustomer =
      !message.from ||
      normalizePhone(message.from) === customerPhone ||
      (!!customerUserId && message.from_user_id === customerUserId)
    const statusKey = message.history_context?.status?.toUpperCase() ?? ''

    let contentType: string
    let contentText: string | null
    let mediaUrl: string | null = null
    let interactiveReplyId: string | null = null
    if (message.type === 'media_placeholder') {
      contentType = 'text'
      contentText = HISTORY_MEDIA_PLACEHOLDER
    } else {
      const parsed = await parseMessageContent(
        message as WhatsAppMessage,
        accessToken
      )
      contentType = toStoredContentType(message.type)
      contentText = parsed.contentText
      mediaUrl = parsed.mediaUrl
      interactiveReplyId = parsed.interactiveReplyId
    }

    const at = parseInt(message.timestamp) * 1000
    if (Number.isNaN(at)) continue
    rows.push({
      conversation_id: conversation.id,
      sender_type: fromCustomer ? 'customer' : 'agent',
      content_type: contentType,
      content_text: contentText,
      media_url: mediaUrl,
      message_id: message.id,
      status:
        HISTORY_STATUS_MAP[statusKey] ?? (fromCustomer ? 'delivered' : 'sent'),
      created_at: new Date(at).toISOString(),
      interactive_reply_id: interactiveReplyId,
    })
    if (!newest || at > newest.at) {
      newest = { at, text: contentText || `[${message.type}]` }
    }
  }
  if (rows.length === 0) return

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabaseAdmin()
      .from('messages')
      .insert(rows.slice(i, i + 500))
    if (error) {
      console.error('[webhook] history insert failed:', thread.id, error)
      return
    }
  }

  // Only move the conversation preview forward — a backfilled chunk
  // must not replace a newer live message as the "last message".
  const currentLast = conversation.last_message_at
    ? new Date(conversation.last_message_at).getTime()
    : 0
  if (newest && newest.at > currentLast) {
    await supabaseAdmin()
      .from('conversations')
      .update({
        last_message_text: newest.text,
        last_message_at: new Date(newest.at).toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversation.id)
  }
}

/**
 * Called for every inbound `messages` entry before processMessage.
 * Returns true when the message id is already stored, so the caller
 * skips it. If the stored row is a history media placeholder, the media
 * Meta just sent is filled in first.
 */
async function fillHistoryMediaPlaceholder(
  message: WhatsAppMessage,
  accessToken: string
): Promise<boolean> {
  if (!message.id) return false
  const { data: stored } = await supabaseAdmin()
    .from('messages')
    .select('id, content_type, content_text')
    .eq('message_id', message.id)
    .limit(1)
    .maybeSingle()
  if (!stored) return false

  if (
    stored.content_type === 'text' &&
    stored.content_text === HISTORY_MEDIA_PLACEHOLDER &&
    message.type !== 'media_placeholder'
  ) {
    const parsed = await parseMessageContent(message, accessToken)
    const { error } = await supabaseAdmin()
      .from('messages')
      .update({
        content_type: toStoredContentType(message.type),
        content_text: parsed.contentText,
        media_url: parsed.mediaUrl,
      })
      .eq('id', stored.id)
    if (error) {
      console.error('[webhook] history media fill-in failed:', error)
    }
  }
  return true
}

/** Coexistence address-book shape (`smb_app_state_sync` field). */
interface SmbStateSyncValue {
  metadata?: { phone_number_id?: string }
  state_sync?: Array<{
    type?: string
    action?: string
    contact?: {
      full_name?: string
      first_name?: string
      /** Missing when the customer hides their number. */
      phone_number?: string
      user_id?: string
      username?: string
    }
  }>
}

/**
 * Import the WhatsApp Business app's address book as contacts (and
 * apply later name edits). `remove` is ignored: deleting a phone
 * contact must not delete the CRM contact and its history.
 */
async function handleSmbAppStateSync(value: SmbStateSyncValue) {
  const phoneNumberId = value.metadata?.phone_number_id
  if (!phoneNumberId || !value.state_sync?.length) return

  const config = await resolveUniqueConfig(phoneNumberId, 'smb_app_state_sync')
  if (!config) return

  for (const item of value.state_sync) {
    if (item.type !== 'contact' || item.action !== 'add') continue
    const phone = item.contact?.phone_number
    const userId = item.contact?.user_id
    if (!phone && !isBsuid(userId)) continue
    await resolveWhatsAppContact(supabaseAdmin(), {
      accountId: config.account_id,
      ownerUserId: config.user_id,
      identity: { phone, userId, username: item.contact?.username },
      name: item.contact?.full_name || item.contact?.first_name,
    })
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: WebhookContact,
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string
) {
  const username = contact.profile?.username ?? null

  // Find or create contact, by number or BSUID.
  const contactOutcome = await resolveWhatsAppContact(supabaseAdmin(), {
    accountId,
    ownerUserId: configOwnerUserId,
    identity: {
      phone: message.from || sharedOwnNumber(message),
      userId: message.from_user_id ?? contact.user_id,
      username,
    },
    name: contact.profile?.name,
  })
  if (!contactOutcome) return
  const contactRecord = contactOutcome.contact
  const contactName = contact.profile?.name || contactRecord.name || ''
  // The number may be hidden now but known from before; '' when never seen.
  const senderPhone = normalizePhone(message.from || contactRecord.phone)
  const senderUserId = contactRecord.wa_user_id ?? null

  // A first-ever message from this number just created the contact —
  // emit before conversation.created so subscribers see the entity
  // exist before anything references it.
  if (contactOutcome.wasCreated) {
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'contact.created', {
      contact_id: contactRecord.id,
      phone: contactRecord.phone,
      name: contactRecord.name,
      user_id: senderUserId,
      username,
      source: 'inbound',
    })
  }

  // Find or create conversation
  const convResult = await findOrCreateConversation(
    accountId,
    configOwnerUserId,
    contactRecord.id
  )
  if (!convResult) return
  const conversation = convResult.conversation

  // Emit conversation.created as soon as the thread is opened — BEFORE
  // the reaction short-circuit below — so a conversation first opened by
  // a reaction still fires the event, and a subscriber always sees the
  // thread open before its first message.received.
  if (convResult.created) {
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
    })
  }

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    return
  }

  // Deletes aren't messages either — mark the original, store nothing.
  if (message.type === 'revoke') {
    await handleRevoke(message.revoke?.original_message_id, conversation.id)
    return
  }

  // Edits likewise rewrite the original rather than adding a bubble.
  if (message.type === 'edit') {
    await handleEdit(message.edit, conversation.id)
    return
  }

  // Parse message content based on type
  const parsed = await parseMessageContent(message, accessToken)
  const { mediaUrl, mediaType, interactiveReplyId } = parsed
  let { contentText } = parsed

  // Cart orders: auto-capture line items into catalog_products and,
  // when the admin has already named them in Settings → Catalog
  // products, re-render the summary with real product names instead of
  // opaque retailer ids. Never throws; on any failure the retailer-id
  // fallback from parseMessageContent stands.
  let orderProductNames: ReadonlyMap<string, string> = new Map()
  if (message.type === 'order' && message.order) {
    orderProductNames = await captureAndResolveOrderProducts(
      supabaseAdmin(),
      accountId,
      message.order
    )
    if (orderProductNames.size > 0) {
      contentText = buildOrderSummary(message.order, orderProductNames)
    }
  }

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, template_name, message_id, status, created_at
  // `mediaType` is intentionally unused — the schema has no media_type
  // column; the MIME type is only used to construct the proxy URL during
  // parseMessageContent. Silence the unused-var warning:
  void mediaType

  // An answer to "may we call you?" is shown in the chat, but it isn't
  // something the customer said: bots and automations must not reply.
  const callPermissionReply = message.interactive?.call_permission_reply
  if (callPermissionReply) {
    contentText = describePermissionReply(callPermissionReply, Number(message.timestamp))
  }

  // A filled-in WhatsApp Flow: stored with its form, readable in the chat.
  const formJson = message.interactive?.nfm_reply?.response_json
  const formReply = formJson
    ? await recordReply(supabaseAdmin(), {
        accountId,
        contactId: contactRecord.id,
        conversationId: conversation.id,
        phone: contactRecord.phone ?? senderPhone,
        contactName: contactRecord.name ?? contactName,
        messageId: message.id,
        receivedAt: new Date(parseInt(message.timestamp) * 1000).toISOString(),
        responseJson: formJson,
      }).catch((err) => {
        console.error('[webhook] storing a form failed:', err instanceof Error ? err.message : err)
        return null
      })
    : null
  if (formJson) contentText = formReply?.text ?? '📋 Form submitted'

  const contentType = callPermissionReply || formJson ? 'text' : toStoredContentType(message.type)

  // Determine whether this is the contact's very first inbound message
  // BEFORE we insert, so the count is accurate. Covers the case where
  // the contact row already exists (manual add / CSV import) but they've
  // never messaged us before — which new_contact_created wouldn't catch.
  const { count: priorCustomerMsgCount } = await supabaseAdmin()
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInboundMessage = (priorCustomerMsgCount ?? 0) === 0

  const { error: msgError } = await supabaseAdmin().from('messages').insert({
    conversation_id: conversation.id,
    sender_type: 'customer',
    content_type: contentType,
    content_text: contentText,
    media_url: mediaUrl,
    message_id: message.id,
    status: 'delivered',
    created_at: new Date(parseInt(message.timestamp) * 1000).toISOString(),
    reply_to_message_id: replyToInternalId,
    // Only populated for content_type='interactive'. Migration 010 added
    // the column; null for every other content_type so existing inserts
    // behave identically.
    interactive_reply_id: interactiveReplyId,
  })

  if (msgError) {
    console.error('Error inserting message:', msgError)
    return
  }

  // Update conversation
  const { error: convError } = await supabaseAdmin()
    .from('conversations')
    .update({
      last_message_text: contentText || `[${message.type}]`,
      last_message_at: new Date().toISOString(),
      unread_count: (conversation.unread_count || 0) + 1,
      updated_at: new Date().toISOString(),
      ...(message.referral && {
        ad_referral: { ...message.referral, at: new Date().toISOString() },
      }),
    })
    .eq('id', conversation.id)

  if (convError) {
    console.error('Error updating conversation:', convError)
  }

  if (callPermissionReply) return

  await reopenClosedChat({ accountId, channel: 'whatsapp', conversation })
  await stopSequencesOnReply(accountId, contactRecord.id)

  // If this contact was a recent broadcast recipient, flag the reply
  // so the broadcast's `replied_count` advances (via the aggregate
  // trigger installed in migration 003).
  await flagBroadcastReplyIfAny(accountId, contactRecord.id)

  // ============================================================
  // Flow runner dispatch.
  //
  // If the runner consumes the message (it either advanced an active
  // run or started a new one), we suppress the `new_message_received`
  // + `keyword_match` automation triggers for this inbound. Customer
  // is navigating the bot menu, not sending a fresh trigger word
  // that should fork into automations.
  //
  // The relationship-level triggers (`new_contact_created`,
  // `first_inbound_message`) still fire even when consumed — those
  // are about WHO is messaging, not what they said.
  //
  // Awaited (not fire-and-forget) because we need the `consumed`
  // result before deciding whether to dispatch automations. The
  // runner has its own try/catch and never throws. Accounts with
  // no active flows take the runner's early-exit "no_match" path
  // basically for free (one indexed SELECT for the active run).
  // ============================================================
  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contactRecord.id,
    conversationId: conversation.id,
    message: formJson
      ? {
          kind: 'form_reply',
          send_id: formReply?.sendId ?? null,
          answers: formReply?.answers ?? {},
          meta_message_id: message.id,
        }
      : interactiveReplyId
        ? {
            kind: 'interactive_reply',
            reply_id: interactiveReplyId,
            reply_title: contentText ?? '',
            meta_message_id: message.id,
          }
        : {
            kind: 'text',
            text: contentText ?? message.text?.body ?? '',
            meta_message_id: message.id,
          },
    isFirstInboundMessage,
  })
  const flowConsumed = flowResult.consumed

  // Fire any automations that react to this webhook event. All dispatches
  // run here (not earlier) so the contact, conversation, and inbound
  // message all exist before any step — including send_message — runs.
  // Awaited one trigger at a time: replies keep a predictable order, and
  // the AI below needs to know whether a rule already answered. The 200
  // went back to Meta before this `after()` block started.
  const inboundText = contentText ?? message.text?.body ?? ''
  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  // Content-level triggers are suppressed when a flow consumed the
  // message — see the comment block above.
  if (!flowConsumed) {
    automationTriggers.push('new_message_received')
    // Answers in a form aren't keywords.
    if (!formJson) automationTriggers.push('keyword_match')
    // Interactive tap → fire the interactive_reply trigger too (only
    // meaningful when a button/list reply actually arrived). Enables
    // automation-only chained menus; when a Flow owns the menu it will
    // have consumed the reply and this is skipped.
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply')
    }
  }
  // new_contact_created fires only when the webhook just auto-created the
  // contact row. first_inbound_message fires whenever this is the contact's
  // first-ever customer-sent message — a superset that also catches
  // manually-imported contacts sending for the first time. We dispatch both
  // so users can pick whichever semantic they want; an automation that
  // listens to only one trigger runs only when that trigger matches.
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')
  const triage = dispatchInboundToTriage({
    accountId,
    conversationId: conversation.id,
    contactId: contactRecord.id,
    contactName: contactRecord.name ?? contactName,
    contactPhone: contactRecord.phone ?? senderPhone,
    ...triageInputFor(message, inboundText),
  })
  const rules = { replied: false, startAi: false }
  for (const triggerType of automationTriggers) {
    const outcome = await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contactRecord.id,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        // Only set on interactive taps; drives the interactive_reply
        // trigger's exact-id match.
        interactive_reply_id: interactiveReplyId ?? undefined,
        // Lets send steps light "typing…" (read-ack of this inbound)
        // right before their reply goes out.
        inbound_message_id: message.id,
      },
    })
    rules.replied ||= outcome.replied
    rules.startAi ||= outcome.startAi
  }

  // AI auto-reply. Runs only for plain-text inbound the deterministic
  // flow runner did NOT consume (flows win over the LLM), and only when
  // the account has enabled it. Awaited inside `after()` (same reason as
  // the webhook dispatch below); `dispatchInboundToAiReply` owns its
  // eligibility gates + try/catch and never throws.
  //
  // AI ticket triage (started above) runs in parallel: it only classifies
  // and alerts the staff number, never messages the customer. Running both
  // concurrently keeps two LLM calls inside the route's maxDuration.
  // Both helpers own their try/catch and never throw.
  let aiReplied = false
  // A button tap normally isn't a question, unless a rule on it hands over to the AI.
  if (!flowConsumed && ((!interactiveReplyId && !formJson) || rules.startAi) && inboundText.trim()) {
    aiReplied = await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      configOwnerUserId,
      // Lets the auto-reply light "typing…" (a read-ack of this inbound)
      // while the LLM generates.
      inboundMessageId: message.id,
      rules,
    })
  }
  await runDefaultActions({
    accountId,
    userId: configOwnerUserId,
    conversationId: conversation.id,
    contactId: contactRecord.id,
    channel: 'whatsapp',
    firstMessage: isFirstInboundMessage,
    answered: flowConsumed || rules.replied || aiReplied,
    botInCharge: flowConsumed || aiReplied,
  })
  await triage

  // message.received webhook (public API). Awaited — not fire-and-forget
  // — because we're inside the route's `after()` block, which only keeps
  // the function alive for promises it can see; a detached promise could
  // be frozen before it delivers. `dispatchWebhookEvent` early-exits
  // when the account has no matching endpoint and never throws.
  // (conversation.created is emitted earlier, right after the thread is
  // opened.)
  // Payload is deliberately self-contained (WATI-style): phone, sender
  // name, timestamp, media, and the STRUCTURED interactive reply
  // (id + title + description) ride along, so a bot subscriber can act
  // without a follow-up API call to resolve the contact or having to
  // match list rows by title. The original minimal fields stay for
  // backward compatibility with existing subscribers.
  // Template quick-reply taps (type 'button') ride the same field, so bot
  // subscribers handle template buttons and interactive buttons identically.
  const interactiveReply =
    message.interactive?.list_reply ??
    message.interactive?.button_reply ??
    (message.button?.text || message.button?.payload
      ? {
          id: message.button.payload || message.button.text || '',
          title: message.button.text || message.button.payload || '',
        }
      : null)
  await dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactRecord.id,
    whatsapp_message_id: message.id,
    content_type: contentType,
    text: contentText,
    // WATI-style enrichment ↓
    /** E.164-normalized sender phone (same value stored on the contact). */
    phone: senderPhone,
    /** Digits-only sender id, WATI's `waId`. */
    wa_id: senderPhone.replace(/\D/g, ''),
    /** Business-scoped user id (BSUID). When the customer hides their
     *  number, `phone` is '' and this is what to send the reply to. */
    user_id: senderUserId,
    /** WhatsApp username, without the @. */
    username,
    /** WhatsApp profile name as sent by Meta. */
    sender_name: contactName,
    /** Contact row's (possibly user-edited) name. */
    contact_name: contactRecord.name ?? contactName,
    timestamp: new Date(parseInt(message.timestamp) * 1000).toISOString(),
    media_url: mediaUrl,
    /** Structured interactive tap — { id, title, description? } — for
     *  list rows and reply buttons alike; null for plain messages. */
    interactive_reply: interactiveReply
      ? {
          type: message.interactive?.type ?? (message.button ? 'button' : null),
          id: interactiveReply.id,
          title: interactiveReply.title,
          description:
            (interactiveReply as { description?: string }).description ?? null,
        }
      : null,
    /** Meta id of the message this one swipe-replied to, if any. */
    reply_to_whatsapp_message_id: message.context?.id ?? null,
    /** Answers of a filled-in WhatsApp Flow, by question. */
    form_answers: formReply?.answers ?? null,
  })

  // order.received webhook — fired IN ADDITION to message.received when
  // the inbound is a cart order, so a payment server can subscribe to
  // just orders without filtering the whole message stream. Coexistence
  // numbers can't use WhatsApp Pay, so the expected consumer builds a
  // payment link (e.g. Razorpay) from `items`/`total_amount` and sends
  // it back into the conversation via the public API. Items are relayed
  // as Meta sent them (item_price in currency UNITS, not subunits) plus
  // a computed total so the receiver doesn't re-derive it.
  if (message.type === 'order' && message.order) {
    const orderItems = message.order.product_items ?? []
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'order.received', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
      whatsapp_message_id: message.id,
      phone: senderPhone,
      wa_id: senderPhone.replace(/\D/g, ''),
      user_id: senderUserId,
      username,
      sender_name: contactName,
      contact_name: contactRecord.name ?? contactName,
      timestamp: new Date(parseInt(message.timestamp) * 1000).toISOString(),
      catalog_id: message.order.catalog_id ?? null,
      /** Free-text note the customer attached to the cart, if any. */
      note: message.order.text ?? null,
      items: orderItems.map((item) => ({
        product_retailer_id: item.product_retailer_id ?? null,
        /** From the local catalog_products map (Settings → Catalog
         *  products); null until the admin names the product there. */
        name: item.product_retailer_id
          ? (orderProductNames.get(item.product_retailer_id) ?? null)
          : null,
        quantity: item.quantity ?? 1,
        item_price: item.item_price ?? 0,
        currency: item.currency ?? null,
      })),
      total_amount: orderItems.reduce(
        (sum, item) => sum + (item.item_price ?? 0) * (item.quantity ?? 1),
        0
      ),
      currency: orderItems[0]?.currency ?? null,
    })
  }
}

// The messages.content_type CHECK constraint (widened in migration 010
// to add 'interactive' for button/list taps) allows:
//   text, image, document, audio, video, location, template, interactive
// Map incoming WhatsApp types that aren't in that list to the closest
// allowed value so the INSERT doesn't fail with a constraint error.
const ALLOWED_CONTENT_TYPES = new Set([
  'text', 'image', 'document', 'audio', 'video',
  'location', 'template', 'interactive',
])

function toStoredContentType(type: string): string {
  return ALLOWED_CONTENT_TYPES.has(type)
    ? type
    : type === 'sticker'
      ? 'image'   // stickers are images
      : type === 'button'
        ? 'interactive'   // template quick-reply tap — same affordance as a button tap
        : 'text'    // reaction, unknown → text fallback
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  const verifyAndBuildUrl = async (
    mediaId: string
  ): Promise<string | null> => {
    try {
      await getMediaUrl({ mediaId, accessToken })
      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          mediaUrl: await verifyAndBuildUrl(message.document.id),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.audio.id),
          mediaType: message.audio.mime_type,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'order': {
      // A cart sent from a product catalog. The messages schema has no
      // structured-order column, so render a readable multi-line summary
      // as text (MessageBubble uses whitespace-pre-wrap, so the line
      // breaks survive). Product names are resolved from the local
      // catalog_products map later in processMessage (this parser has
      // no account context) — here items render by retailer id as a
      // fallback. Subscribers that need the STRUCTURED cart — e.g. a
      // server generating a Razorpay payment link — get it via the
      // `order.received` webhook dispatched in processMessage, and
      // must not parse this display string.
      return {
        ...empty,
        contentText: buildOrderSummary(message.order ?? {}, new Map()),
      }
    }

    case 'button': {
      // The customer tapped a quick-reply button on a TEMPLATE message.
      // Meta delivers this as type 'button' (NOT 'interactive'). Show the
      // visible label in the inbox bubble and expose the developer-defined
      // payload as the stable id so bots/flows can route on it — falling
      // back to the label when the template button carries no payload.
      const btn = message.button
      if (btn?.text || btn?.payload) {
        return {
          ...empty,
          contentText: btn.text || btn.payload || null,
          interactiveReplyId: btn.payload || btn.text || null,
        }
      }
      return { ...empty, contentText: '[Button reply]' }
    }

    case 'contacts': {
      const cards = (message.contacts ?? []).map((card) =>
        [card.name?.formatted_name, ...(card.phones ?? []).map((p) => p.phone || p.wa_id)]
          .filter(Boolean)
          .join(' ')
      )
      const label = sharedOwnNumber(message) ? '📱 Shared their phone number:' : '👤 Contact:'
      return { ...empty, contentText: `${label} ${cards.filter(Boolean).join(', ')}`.trim() }
    }

    default:
      return {
        ...empty,
        contentText: `[Unsupported message type: ${message.type}]`,
      }
  }
}

/**
 * The customer's own number, when this message answers our request for it.
 * Any other shared contact card is somebody else's number.
 */
function sharedOwnNumber(message: WhatsAppMessage): string | null {
  if (message.type !== 'contacts') return null
  const card = message.contacts?.find((c) => c.origin === 'contact_request')
  const phone = normalizePhone(card?.phones?.[0]?.wa_id || card?.phones?.[0]?.phone || '')
  return isValidE164(phone) ? phone : null
}

async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
) {
  // Look for an existing conversation in this account, oldest-first.
  //
  // We deliberately do NOT use `.single()` here. `.single()` errors on
  // *both* 0 rows and ≥2 rows, and the old code treated any error as
  // "none found" and inserted a new row. So once two conversations
  // existed for a contact (from a race — Meta retries a delivery, or a
  // batch fans out to concurrent runs), every subsequent inbound
  // message errored on the lookup and created yet another conversation,
  // snowballing into a wall of duplicate chats (issue #363).
  //
  // Ordering oldest-first and taking one row makes the lookup resolve to
  // the same canonical survivor the dedup migration (036) keeps, so any
  // pre-existing duplicates converge instead of compounding.
  const { data: existingRows, error: findError } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('channel', 'whatsapp')
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // resolveWhatsAppContact.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert, and the unique index
    // (migration 036) rejected the duplicate. Re-resolve the winning
    // row instead of dropping the message — mirrors resolveWhatsAppContact.
    if (isUniqueViolation(createError)) {
      const { data: raced } = await supabaseAdmin()
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .eq('channel', 'whatsapp')
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}
