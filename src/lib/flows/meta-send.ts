import {
  sendInteractiveButtons,
  sendInteractiveCtaUrl,
  sendInteractiveList,
  sendInteractiveObject,
  sendMediaMessage,
  sendTextMessage,
  type InteractiveButton,
  type InteractiveListSection,
  type MediaKind,
} from '@/lib/whatsapp/meta-api'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'
import { recipientAttempts, recipientOf } from '@/lib/whatsapp/recipient'
import { supabaseAdmin } from './admin-client'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { catalogMessage, catalogProblems, parseCatalog } from '@/lib/whatsapp/catalog'
import { engineSendSocial, resolveSocialTarget } from '@/lib/social/send'

// ------------------------------------------------------------
// Flows-side Meta sender (interactive variants).
//
// Mirrors src/lib/automations/meta-send.ts (engineSendText /
// engineSendTemplate) but emits interactive button + list messages.
// Kept separate from the automations file so the two engines don't
// fight over each other's shape — once both stabilize, the
// phone-variant retry + DB persistence are obvious extraction
// candidates into a shared base.
//
// PR #1 ships this in isolation: callers don't exist yet. PR #2
// brings the flow runner online and wires it up. Shipping it now
// keeps the foundation PR self-contained and unit-testable.
// ------------------------------------------------------------

interface SendTextEngineArgs {
  /** Account-level tenancy key. Drives contact + whatsapp_config
   *  lookups so a flow authored by user A still sends through the
   *  WhatsApp number user B saved on the same account. */
  accountId: string
  /** Original author of the flow — used for INSERT audit columns
   *  and for resolving the agent's identity in logs. Not consulted
   *  for tenancy. */
  userId: string
  conversationId: string
  contactId: string
  text: string
  /** Marks the persisted message row `ai_generated = true` so the inbox
   *  badges it as an AI reply. Only the auto-reply bot sets this;
   *  deterministic Flow/automation sends leave it false. */
  aiGenerated?: boolean
}

/**
 * Send a plain-text WhatsApp message from the Flows engine.
 *
 * Used by the runner's `send_message` and `collect_input` nodes —
 * both prompt the customer with text and either auto-advance (the
 * send_message case) or suspend awaiting a text reply (collect_input).
 *
 * Wraps the same phone-variant retry + DB persistence pattern as the
 * interactive senders; the duplication will be DRY'd into a shared
 * `engineSendBase` once the v2 features (templates with variables,
 * media sends) settle.
 */
export async function engineSendText(
  args: SendTextEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  // Instagram / Messenger thread → send through the connected Page.
  const social = await resolveSocialTarget(db, args.accountId, args.conversationId)
  if (social) {
    return engineSendSocial(db, args.accountId, social, { kind: 'text', text: args.text }, {
      aiGenerated: args.aiGenerated,
    })
  }

  const { data: contact, error: contactErr } = await db
    .from('contacts')
    .select('*')
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (contactErr || !contact) {
    throw new Error('contact not found for this account')
  }

  const recipient = recipientOf(contact)
  if (!recipient) {
    throw new Error(contact.phone ? `contact phone invalid: ${contact.phone}` : 'contact has no phone number')
  }

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', args.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = decrypt(config.access_token)

  const attempt = async (phone: string): Promise<string> => {
    const r = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      text: args.text,
    })
    return r.messageId
  }

  const variants = recipientAttempts(recipient)
  let workingRecipient = recipient
  let waMessageId = ''
  let lastError: unknown = null
  for (const v of variants) {
    try {
      waMessageId = await attempt(v)
      workingRecipient = v
      lastError = null
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!isRecipientNotAllowedError(msg)) throw err
      lastError = err
    }
  }
  if (lastError) throw lastError

  if (workingRecipient !== recipient) {
    await db.from('contacts').update({ phone: workingRecipient }).eq('id', contact.id)
  }

  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: args.conversationId,
    sender_type: 'bot',
    content_type: 'text',
    content_text: args.text,
    message_id: waMessageId,
    status: 'sent',
    ai_generated: args.aiGenerated ?? false,
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: args.text,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.conversationId)

  await dispatchWebhookEvent(db, args.accountId, 'message.sent', {
    conversation_id: args.conversationId,
    contact_id: args.contactId,
    whatsapp_message_id: waMessageId,
    content_type: 'text',
    text: args.text,
    sender_type: 'bot',
  })

  return { whatsapp_message_id: waMessageId }
}

interface SendMediaEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  kind: MediaKind | 'sticker'
  /** Public URL Meta fetches at send time. */
  link: string
  caption?: string
  /** Document-only; ignored by Meta for image/video. */
  filename?: string
}

/**
 * Send an image / video / document from the Flows engine.
 *
 * Used by the runner's `send_media` node. Auto-advances after the
 * send lands (same suspend semantics as send_message). Same
 * phone-variant retry + DB persistence as the text/interactive
 * senders; persists the outgoing message with `content_type` matching
 * the media kind so the inbox renders the right preview.
 */
export async function engineSendMedia(
  args: SendMediaEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  const social = await resolveSocialTarget(db, args.accountId, args.conversationId)
  if (social) {
    return engineSendSocial(
      db,
      args.accountId,
      social,
      {
        kind: 'media',
        mediaKind: args.kind === 'sticker' ? 'image' : args.kind,
        url: args.link,
      },
      { caption: args.caption },
    )
  }

  const { data: contact, error: contactErr } = await db
    .from('contacts')
    .select('*')
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (contactErr || !contact) {
    throw new Error('contact not found for this account')
  }

  const recipient = recipientOf(contact)
  if (!recipient) {
    throw new Error(contact.phone ? `contact phone invalid: ${contact.phone}` : 'contact has no phone number')
  }

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', args.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = decrypt(config.access_token)

  const attempt = async (phone: string): Promise<string> => {
    const r = await sendMediaMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      kind: args.kind,
      link: args.link,
      caption: args.caption,
      filename: args.filename,
    })
    return r.messageId
  }

  const variants = recipientAttempts(recipient)
  let workingRecipient = recipient
  let waMessageId = ''
  let lastError: unknown = null
  for (const v of variants) {
    try {
      waMessageId = await attempt(v)
      workingRecipient = v
      lastError = null
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!isRecipientNotAllowedError(msg)) throw err
      lastError = err
    }
  }
  if (lastError) throw lastError

  if (workingRecipient !== recipient) {
    await db.from('contacts').update({ phone: workingRecipient }).eq('id', contact.id)
  }

  // content_type='image'|'video'|'document' — these are already in the
  // messages_content_type_check constraint (migration 001 + 010).
  // content_text carries the caption (or empty) so the conversation
  // list preview shows something meaningful when the user glances at it.
  const preview = args.caption?.trim() || `[${args.kind}]`
  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: args.conversationId,
    sender_type: 'bot',
    // The content_type CHECK has no 'sticker'; it renders as an image.
    content_type: args.kind === 'sticker' ? 'image' : args.kind,
    content_text: args.caption ?? null,
    media_url: args.link,
    message_id: waMessageId,
    status: 'sent',
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: preview,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.conversationId)

  await dispatchWebhookEvent(db, args.accountId, 'message.sent', {
    conversation_id: args.conversationId,
    contact_id: args.contactId,
    whatsapp_message_id: waMessageId,
    content_type: args.kind,
    text: args.caption ?? null,
    media_url: args.link,
    sender_type: 'bot',
  })

  return { whatsapp_message_id: waMessageId }
}

interface SendInteractiveButtonsEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  bodyText: string
  buttons: InteractiveButton[]
  headerText?: string
  footerText?: string
}

interface SendInteractiveListEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  bodyText: string
  buttonLabel: string
  sections: InteractiveListSection[]
  headerText?: string
  footerText?: string
}

/**
 * Send an interactive-button WhatsApp message from the Flows engine.
 *
 * Persists the outgoing message to `messages` with
 * `content_type='interactive'` and `sender_type='bot'` so the inbox
 * surfaces it with the "Button reply" affordance and the conversation
 * thread reflects the bot's prompt.
 *
 * Returns the Meta message id so the caller (engine) can stash it on
 * the `flow_runs.last_prompt_message_id` field for later reference.
 */
export async function engineSendInteractiveButtons(
  args: SendInteractiveButtonsEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: 'buttons' })
}

/**
 * Send an interactive-list WhatsApp message from the Flows engine.
 * Used when the flow needs more than 3 options (Meta's button cap).
 */
export async function engineSendInteractiveList(
  args: SendInteractiveListEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: 'list' })
}

/**
 * Send a message with a button that opens a web page. Instagram and
 * Messenger have no such button, so there the link goes out as text.
 */
export async function engineSendCtaUrl(
  args: SendCtaUrlEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: 'cta_url' })
}

interface Recipient {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
}

/** Send a published WhatsApp Flow ("form"). The answer comes back with the
 *  id of the `wa_form_sends` row, which says who was asked and by which run. */
export async function engineSendForm(
  args: Recipient & {
    formId: string
    flowRunId?: string
    bodyText: string
    footerText?: string
    buttonText: string
  },
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()
  const { data: form, error } = await db
    .from('wa_forms')
    .select('id, name, status, meta_flow_id, has_endpoint')
    .eq('id', args.formId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!form) throw new Error('the WhatsApp Flow was deleted')
  if (form.status !== 'published' || !form.meta_flow_id) {
    throw new Error(`the WhatsApp Flow "${form.name}" is not published`)
  }
  const { data: sent, error: sendError } = await db
    .from('wa_form_sends')
    .insert({
      account_id: args.accountId,
      form_id: form.id,
      contact_id: args.contactId,
      conversation_id: args.conversationId,
      flow_run_id: args.flowRunId ?? null,
    })
    .select('id')
    .single()
  if (sendError || !sent) throw new Error(sendError?.message ?? 'could not prepare the form')
  try {
    return await sendInteractiveViaMeta({
      ...args,
      kind: 'object',
      what: 'WhatsApp Flows',
      interactive: {
        type: 'flow',
        body: { text: args.bodyText },
        ...(args.footerText && { footer: { text: args.footerText } }),
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: sent.id,
            flow_id: form.meta_flow_id,
            flow_cta: args.buttonText,
            flow_action: form.has_endpoint ? 'data_exchange' : 'navigate',
          },
        },
      },
      shown: {
        kind: 'buttons',
        body: args.bodyText,
        footer: args.footerText,
        buttons: [{ id: 'form', title: args.buttonText }],
      },
    })
  } catch (err) {
    // Never reached the customer, so it doesn't count as sent.
    await db.from('wa_form_sends').delete().eq('id', sent.id)
    throw err
  }
}

/** Send the catalog, or some of its products. */
export async function engineSendCatalog(
  args: Recipient & { config: Record<string, unknown> },
): Promise<{ whatsapp_message_id: string }> {
  const problem = catalogProblems(args.config)[0]
  if (problem) throw new Error(problem.message)
  const config = parseCatalog(args.config)
  let catalogId: string | null = null
  let names: string[] = []
  if (config.mode === 'products') {
    const { data, error } = await supabaseAdmin()
      .from('catalog_products')
      .select('retailer_id, name, catalog_id')
      .eq('account_id', args.accountId)
      .order('last_seen_at', { ascending: false })
    if (error) throw new Error(error.message)
    const all = (data ?? []) as { retailer_id: string; name: string | null; catalog_id: string | null }[]
    const chosen = config.products!.map((id) => all.find((p) => p.retailer_id === id))
    if (chosen.some((p) => !p)) {
      throw new Error('a chosen product was removed from Settings → Catalog products')
    }
    // A WhatsApp number has one catalog, so one known id serves them all.
    catalogId = chosen.find((p) => p?.catalog_id)?.catalog_id ?? all.find((p) => p.catalog_id)?.catalog_id ?? null
    if (!catalogId) throw new Error('add the catalog ID in Settings → Catalog products')
    names = chosen.map((p) => p!.name || p!.retailer_id)
  }
  return sendInteractiveViaMeta({
    ...args,
    kind: 'object',
    what: 'Catalogs',
    bodyText: config.text,
    interactive: catalogMessage(config, catalogId),
    shown: {
      kind: 'buttons',
      header: config.mode === 'products' ? config.header_text || undefined : undefined,
      body: names.length ? `${config.text}\n\n${names.map((n) => `• ${n}`).join('\n')}` : config.text,
      footer: config.footer_text || undefined,
      buttons: [{ id: 'catalog', title: names.length ? 'View items' : 'View catalog' }],
    },
  })
}

interface SendObjectArgs extends Recipient {
  bodyText: string
  interactive: Record<string, unknown>
  /** How the inbox shows it. */
  shown: InteractiveMessagePayload
  /** Named when the chat isn't on WhatsApp. */
  what: string
}

interface SendCtaUrlEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  bodyText: string
  footerText?: string
  buttonText: string
  url: string
}

type SendInput =
  | (SendObjectArgs & { kind: 'object' })
  | (SendCtaUrlEngineArgs & { kind: 'cta_url' })
  | (SendInteractiveButtonsEngineArgs & { kind: 'buttons' })
  | (SendInteractiveListEngineArgs & { kind: 'list' })

async function sendInteractiveViaMeta(
  input: SendInput,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  // Instagram / Messenger: buttons and list rows become quick replies.
  const social = await resolveSocialTarget(db, input.accountId, input.conversationId)
  // What the inbox shows for a link button, and what social channels get.
  const linkText =
    input.kind === 'cta_url' ? `${input.bodyText}\n\n${input.buttonText}: ${input.url}` : ''
  if (social && input.kind === 'cta_url') {
    return engineSendSocial(db, input.accountId, social, { kind: 'text', text: linkText })
  }
  if (social && input.kind === 'object') {
    throw new Error(`${input.what} can only be sent on WhatsApp`)
  }
  if (social && input.kind !== 'cta_url' && input.kind !== 'object') {
    const payload =
      input.kind === 'buttons'
        ? {
            kind: 'buttons' as const,
            body: input.bodyText,
            header: input.headerText,
            footer: input.footerText,
            buttons: input.buttons,
          }
        : {
            kind: 'list' as const,
            body: input.bodyText,
            header: input.headerText,
            footer: input.footerText,
            button_label: input.buttonLabel,
            sections: input.sections,
          }
    return engineSendSocial(db, input.accountId, social, { kind: 'interactive', payload })
  }

  // Scope the contact + whatsapp_config lookups by account_id —
  // same defense-in-depth rationale as automations/meta-send.ts.
  // Migration 017 moved both tables to account-scoped tenancy.
  const { data: contact, error: contactErr } = await db
    .from('contacts')
    .select('*')
    .eq('id', input.contactId)
    .eq('account_id', input.accountId)
    .maybeSingle()
  if (contactErr || !contact) {
    throw new Error('contact not found for this account')
  }

  const recipient = recipientOf(contact)
  if (!recipient) {
    throw new Error(contact.phone ? `contact phone invalid: ${contact.phone}` : 'contact has no phone number')
  }

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', input.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = decrypt(config.access_token)

  const attempt = async (phone: string): Promise<string> => {
    if (input.kind === 'buttons') {
      const r = await sendInteractiveButtons({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        bodyText: input.bodyText,
        buttons: input.buttons,
        headerText: input.headerText,
        footerText: input.footerText,
      })
      return r.messageId
    }
    if (input.kind === 'object') {
      const r = await sendInteractiveObject({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        interactive: input.interactive,
      })
      return r.messageId
    }
    if (input.kind === 'cta_url') {
      const r = await sendInteractiveCtaUrl({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        bodyText: input.bodyText,
        footerText: input.footerText,
        buttonText: input.buttonText,
        url: input.url,
      })
      return r.messageId
    }
    const r = await sendInteractiveList({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      bodyText: input.bodyText,
      buttonLabel: input.buttonLabel,
      sections: input.sections,
      headerText: input.headerText,
      footerText: input.footerText,
    })
    return r.messageId
  }

  // Same phone-variant retry as automations/meta-send.ts. Numbers
  // registered with/without a trunk 0 + Meta's sandbox quirks all
  // need this to reliably land a message.
  const variants = recipientAttempts(recipient)
  let workingRecipient = recipient
  let waMessageId = ''
  let lastError: unknown = null
  for (const v of variants) {
    try {
      waMessageId = await attempt(v)
      workingRecipient = v
      lastError = null
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!isRecipientNotAllowedError(msg)) throw err
      lastError = err
    }
  }
  if (lastError) throw lastError

  if (workingRecipient !== recipient) {
    await db.from('contacts').update({ phone: workingRecipient }).eq('id', contact.id)
  }

  // Persist the bot's prompt to the messages table so it appears in
  // the inbox. content_type='interactive' is supported as of
  // migration 010; sender_type='bot' distinguishes flow sends from
  // manual agent sends (the conversation list preview will pick up
  // last_message_text as a sensible summary).
  //
  // We do NOT set interactive_reply_id here — that column is reserved
  // for the customer's tap on this message, populated by the webhook
  // when their reply arrives. We DO persist the structured payload so
  // the inbox thread re-renders the buttons/rows the bot sent (round-
  // trip), matching the composer + automation send paths.
  const interactivePayload: InteractiveMessagePayload | null =
    input.kind === 'cta_url'
      ? null
      : input.kind === 'object'
      ? input.shown
      : input.kind === 'buttons'
      ? {
          kind: 'buttons',
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          buttons: input.buttons,
        }
      : {
          kind: 'list',
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          button_label: input.buttonLabel,
          sections: input.sections,
        }

  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: input.conversationId,
    sender_type: 'bot',
    content_type: interactivePayload ? 'interactive' : 'text',
    content_text: interactivePayload ? input.bodyText : linkText,
    interactive_payload: interactivePayload,
    message_id: waMessageId,
    status: 'sent',
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: input.bodyText,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', input.conversationId)

  await dispatchWebhookEvent(db, input.accountId, 'message.sent', {
    conversation_id: input.conversationId,
    contact_id: input.contactId,
    whatsapp_message_id: waMessageId,
    content_type: interactivePayload ? 'interactive' : 'text',
    text: interactivePayload ? input.bodyText : linkText,
    sender_type: 'bot',
  })

  return { whatsapp_message_id: waMessageId }
}
