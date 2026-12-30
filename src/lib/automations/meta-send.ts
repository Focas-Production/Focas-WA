import { sendTextMessage, sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import type { MessageTemplate } from '@/types'
import type { SendTimeParams } from '@/lib/whatsapp/template-send-builder'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
} from '@/lib/flows/meta-send'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'
import {
  AUTH_TEMPLATE_NEEDS_PHONE,
  isBsuid,
  needsPhoneNumber,
  recipientAttempts,
  recipientOf,
} from '@/lib/whatsapp/recipient'
import { resolveStoredValues } from '@/lib/whatsapp/template-fields'
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard'
import { supabaseAdmin } from './admin-client'
import {
  canReceiveAutomationTemplate,
  AUTOMATION_TEMPLATES_BLOCKED_MESSAGE,
} from '@/lib/contacts/campaign-consent'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { engineSendSocial, resolveSocialTarget, SOCIAL_CHANNEL_LABEL } from '@/lib/social/send'
import {
  getTemplateCharge,
  chargeTemplateSend,
  stampChargeReference,
  refundTemplateCharge,
} from '@/lib/wallet/wallet'

// ------------------------------------------------------------
// Automation-side Meta sender.
//
// Mirrors the logic in src/app/api/whatsapp/send/route.ts but uses
// the service-role client (engine has no cookies) and accepts the
// user / conversation / contact identifiers the engine already has
// on hand. Kept here (rather than refactoring the user-facing send
// route) to avoid risk to the working manual-send path — they can
// converge in a later refactor.
// ------------------------------------------------------------

interface SendTextArgs {
  /** Account-level tenancy key. Drives contact + whatsapp_config
   *  lookups so an automation authored by user A still sends through
   *  the WhatsApp number user B saved on the same account. */
  accountId: string
  /** Original author of the automation/flow — used for INSERT audit
   *  columns (messages.sender_id-ish) and for resolving the agent's
   *  identity in logs. Not consulted for tenancy. */
  userId: string
  conversationId: string
  contactId: string
  text: string
}

interface SendTemplateArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  templateName: string
  language?: string
  /** Values by variable name, see lib/whatsapp/template-fields. */
  variables?: Record<string, string>
  /** Attributes the wallet charge to this automation in usage reports. */
  automationId?: string
}

export async function engineSendText(args: SendTextArgs): Promise<{ whatsapp_message_id: string }> {
  return sendViaMeta({ ...args, kind: 'text' })
}

export async function engineSendTemplate(
  args: SendTemplateArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendViaMeta({ ...args, kind: 'template' })
}

interface SendInteractiveArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  payload: InteractiveMessagePayload
}

/**
 * Send an interactive (reply-buttons or list) message from the
 * automation engine.
 *
 * Delegates to the Flows interactive senders
 * (`engineSendInteractiveButtons` / `engineSendInteractiveList`), which
 * already own the account-scoped lookup, phone-variant retry, and the
 * `messages` insert with `interactive_payload` + `sender_type='bot'`.
 * Both engines want identical behaviour here, so there's one
 * implementation rather than a second hand-rolled copy that could drift.
 */
export async function engineSendInteractive(
  args: SendInteractiveArgs,
): Promise<{ whatsapp_message_id: string }> {
  const { payload, accountId, userId, conversationId, contactId } = args
  const common = { accountId, userId, conversationId, contactId }
  if (payload.kind === 'buttons') {
    return engineSendInteractiveButtons({
      ...common,
      bodyText: payload.body,
      headerText: payload.header,
      footerText: payload.footer,
      buttons: payload.buttons,
    })
  }
  return engineSendInteractiveList({
    ...common,
    bodyText: payload.body,
    buttonLabel: payload.button_label,
    headerText: payload.header,
    footerText: payload.footer,
    sections: payload.sections,
  })
}

/** "2" before "10", which a plain sort gets wrong. */
function positionalValues(variables: Record<string, string>): string[] {
  return Object.keys(variables)
    .filter((k) => !k.startsWith('button.'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((k) => variables[k])
}

type SendInput =
  | (SendTextArgs & { kind: 'text' })
  | (SendTemplateArgs & { kind: 'template' })

async function sendViaMeta(input: SendInput): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  // Instagram / Messenger thread → send through the connected Page.
  // Templates are WhatsApp-only, so a template step fails with a clear
  // reason in the automation log instead of a confusing Meta error.
  const social = await resolveSocialTarget(db, input.accountId, input.conversationId)
  if (social) {
    if (input.kind === 'template') {
      throw new Error(
        `Templates can only be sent on WhatsApp — this conversation is on ${SOCIAL_CHANNEL_LABEL[social.channel]}.`,
      )
    }
    return engineSendSocial(db, input.accountId, social, { kind: 'text', text: input.text })
  }

  // Scope the contact + config lookups by account_id, not user_id.
  // The engine uses the service-role client (bypassing RLS); without
  // this filter, an authenticated user could fire their own
  // automations against another tenant's contact UUID and send via
  // their own WhatsApp config to that contact's phone. The 017
  // migration moved both tables to account-scoped tenancy, so the
  // check is the same defense-in-depth as before, just keyed on the
  // new tenancy column.
  const { data: contact, error: contactErr } = await db
    .from('contacts')
    .select('*')
    .eq('id', input.contactId)
    .eq('account_id', input.accountId)
    .maybeSingle()
  if (contactErr || !contact) {
    throw new Error('contact not found for this account')
  }

  // Per-contact switch (migration 048): fails this step before the
  // wallet debit; the engine logs the reason on the run.
  if (input.kind === 'template' && !canReceiveAutomationTemplate(contact)) {
    throw new Error(AUTOMATION_TEMPLATES_BLOCKED_MESSAGE)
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

  // With the template's own definition, its media header, header variable and
  // link buttons are sent too. Checked before the wallet is charged.
  let template: MessageTemplate | undefined
  let messageParams: SendTimeParams | undefined
  if (input.kind === 'template') {
    const { data: row, error: rowError } = await db
      .from('message_templates')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('name', input.templateName)
      .eq('language', input.language || 'en_US')
      .maybeSingle()
    if (rowError) throw new Error(`template lookup failed: ${rowError.message}`)
    if (needsPhoneNumber(recipient, row?.category)) throw new Error(AUTH_TEMPLATE_NEEDS_PHONE)
    if (isMessageTemplate(row)) {
      template = row
      messageParams = resolveStoredValues(row, input.variables ?? {})
    }
  }

  const attempt = async (phone: string): Promise<string> => {
    if (input.kind === 'template') {
      const r = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        templateName: input.templateName,
        language: input.language,
        template,
        messageParams,
        // Not synced here: body values only, in order.
        params: template ? undefined : positionalValues(input.variables ?? {}),
      })
      return r.messageId
    }
    const r = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      text: input.text,
    })
    return r.messageId
  }

  // Template sends are prepaid — debit the wallet before the Meta
  // call (throws on insufficient balance, which fails this automation
  // step with a clear message), refund if every variant is rejected.
  let walletChargeRef: string | null = null
  if (input.kind === 'template') {
    const { category, pricePaise } = await getTemplateCharge(
      input.accountId,
      input.templateName,
      input.language,
    )
    walletChargeRef = `prep:${crypto.randomUUID()}`
    await chargeTemplateSend({
      accountId: input.accountId,
      reference: walletChargeRef,
      category,
      pricePaise,
      description: `Template "${input.templateName}" to ${recipient} (automation)`,
      createdBy: input.userId,
      source: 'automation',
      sourceRef: input.automationId ?? null,
      templateName: input.templateName,
    })
  }

  // Same phone-variant retry as /api/whatsapp/send — Meta sandbox and
  // numbers registered with/without a trunk 0 both require this to
  // reliably land a message.
  const variants = recipientAttempts(recipient)
  let workingRecipient = recipient
  let waMessageId = ''
  let lastError: unknown = null
  try {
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
  } catch (err) {
    if (walletChargeRef) {
      await refundTemplateCharge(walletChargeRef, 'Meta send failed')
    }
    throw err
  }

  if (walletChargeRef && waMessageId) {
    await stampChargeReference(walletChargeRef, waMessageId)
  }

  if (workingRecipient !== recipient) {
    await db.from('contacts').update({ phone: workingRecipient }).eq('id', contact.id)
  }

  // Persist the sent message so it appears in the inbox with a real
  // Meta message id. sender_type='bot' distinguishes automation sends
  // from manual agent sends.
  const content_type = input.kind === 'template' ? 'template' : 'text'
  const content_text = input.kind === 'text' ? input.text : null
  const template_name = input.kind === 'template' ? input.templateName : null

  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: input.conversationId,
    sender_type: 'bot',
    content_type,
    content_text,
    template_name,
    message_id: waMessageId,
    status: 'sent',
  })
  if (msgErr) {
    // Meta already has the message; record the DB error but don't pretend
    // the send failed. The engine wraps this in a log line.
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text:
        input.kind === 'template' ? `[template:${input.templateName}]` : input.text,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', input.conversationId)

  // Webhook fan-out — bot sends fire the same events as agent sends.
  if (input.kind === 'template') {
    await dispatchWebhookEvent(db, input.accountId, 'template.message.sent', {
      conversation_id: input.conversationId,
      contact_id: contact.id,
      whatsapp_message_id: waMessageId,
      template_name: input.templateName,
      phone: isBsuid(workingRecipient) ? null : workingRecipient,
      sender_type: 'bot',
    })
  } else {
    await dispatchWebhookEvent(db, input.accountId, 'message.sent', {
      conversation_id: input.conversationId,
      contact_id: contact.id,
      whatsapp_message_id: waMessageId,
      content_type: 'text',
      text: input.text,
      phone: isBsuid(workingRecipient) ? null : workingRecipient,
      sender_type: 'bot',
    })
  }

  return { whatsapp_message_id: waMessageId }
}
