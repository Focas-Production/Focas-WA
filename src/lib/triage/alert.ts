import type { SupabaseClient } from '@supabase/supabase-js'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  sanitizePhoneForMeta,
  isValidE164,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'
import {
  getTemplateCharge,
  chargeTemplateSend,
  stampChargeReference,
  refundTemplateCharge,
} from '@/lib/wallet/wallet'
import type { MessageTemplate } from '@/types'

export interface AlertSettings {
  alertPhone: string
  templateName: string
  templateLanguage: string
}

export interface AlertDetails {
  studentName: string
  studentPhone: string
  category: string
  summary: string
  latestMessage: string
}

/** Meta rejects template params with newlines, tabs or 4+ spaces, and
 *  empty strings. Flatten + cap so a long student message can't fail
 *  the send. */
export function toTemplateParam(value: string, max = 250): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  const capped = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
  return capped || '-'
}

/** Highest {{n}} in the template body (0 when it has no variables). */
export function countBodyVariables(bodyText: string | null | undefined): number {
  let max = 0
  for (const m of (bodyText ?? '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
    max = Math.max(max, Number(m[1]))
  }
  return max
}

/** Values in the fixed order documented in migration 055. */
export function buildAlertParams(details: AlertDetails, count: number): string[] {
  const ordered = [
    details.studentName,
    details.studentPhone,
    details.category,
    details.summary,
    details.latestMessage,
  ].map((v) => toTemplateParam(v))
  const out: string[] = []
  for (let i = 0; i < count; i++) out.push(ordered[i] ?? '-')
  return out
}

/**
 * Send the HIGH-priority alert template to the staff alert number.
 * Only the staff number is messaged — never the student. Throws on
 * failure (caller records the error on the ticket).
 */
export async function sendHighPriorityAlert(
  db: SupabaseClient,
  accountId: string,
  settings: AlertSettings,
  details: AlertDetails,
): Promise<string> {
  const sanitized = sanitizePhoneForMeta(settings.alertPhone)
  if (!isValidE164(sanitized)) {
    throw new Error(`Alert phone is not a valid number: ${settings.alertPhone}`)
  }

  const { data: config } = await db
    .from('whatsapp_config')
    .select('phone_number_id, access_token')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!config) throw new Error('WhatsApp is not configured for this account')
  const accessToken = decrypt(config.access_token)

  const { data: template } = await db
    .from('message_templates')
    .select('*')
    .eq('account_id', accountId)
    .eq('name', settings.templateName)
    .eq('language', settings.templateLanguage)
    .limit(1)
    .maybeSingle()
  if (!template) {
    throw new Error(
      `Template "${settings.templateName}" (${settings.templateLanguage}) not found — sync templates in Settings.`,
    )
  }

  const params = buildAlertParams(
    details,
    countBodyVariables((template as MessageTemplate).body_text),
  )

  // Template sends are prepaid — same wallet flow as automations.
  const { category, pricePaise } = await getTemplateCharge(
    accountId,
    settings.templateName,
    settings.templateLanguage,
  )
  const chargeRef = `prep:${crypto.randomUUID()}`
  await chargeTemplateSend({
    accountId,
    reference: chargeRef,
    category,
    pricePaise,
    description: `Ticket alert "${settings.templateName}" to ${sanitized}`,
    source: 'automation',
    sourceRef: 'ticket-alert',
    templateName: settings.templateName,
  })

  let messageId = ''
  let lastError: unknown = null
  try {
    for (const phone of phoneVariants(sanitized)) {
      try {
        const r = await sendTemplateMessage({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: phone,
          templateName: settings.templateName,
          language: settings.templateLanguage,
          template: template as MessageTemplate,
          messageParams: { body: params },
        })
        messageId = r.messageId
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
    await refundTemplateCharge(chargeRef, 'Ticket alert send failed')
    throw err
  }

  if (messageId) await stampChargeReference(chargeRef, messageId)
  return messageId
}
