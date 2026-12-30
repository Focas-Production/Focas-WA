import { isValidE164, phoneVariants, sanitizePhoneForMeta } from './phone-utils'

/**
 * Who a WhatsApp message goes to.
 *
 * Normally a phone number. A customer who hides their number behind a
 * username is known only by Meta's business-scoped user id (BSUID), e.g.
 * "IN.1199669462526114". Both travel as one string, the `to` argument of the
 * Meta helpers; `recipientField` puts it in the field Meta expects.
 */

const BSUID = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/

export function isBsuid(value: unknown): value is string {
  return typeof value === 'string' && BSUID.test(value)
}

interface Reachable {
  phone?: string | null
  wa_user_id?: string | null
}

/** Digits of the phone, else the BSUID, else null: this contact can't be reached. */
export function recipientOf(contact: Reachable | null | undefined): string | null {
  const phone = sanitizePhoneForMeta(contact?.phone ?? '')
  if (isValidE164(phone)) return phone
  return isBsuid(contact?.wa_user_id) ? contact.wa_user_id : null
}

/** What to try, in order: spellings of a phone number, or the BSUID as it is. */
export function recipientAttempts(recipient: string): string[] {
  return isBsuid(recipient) ? [recipient] : phoneVariants(recipient)
}

/** Meta takes a phone number in `to` and a BSUID in `recipient`. */
export function recipientField(recipient: string): { to: string } | { recipient: string } {
  return isBsuid(recipient) ? { recipient } : { to: recipient }
}

export const AUTH_TEMPLATE_NEEDS_PHONE =
  'This customer hides their phone number. WhatsApp sends login code templates only to a phone number.'

/** Login code templates can't go to a BSUID. Check before the wallet is charged. */
export function needsPhoneNumber(recipient: string, category: string | null | undefined): boolean {
  return isBsuid(recipient) && category?.toUpperCase() === 'AUTHENTICATION'
}
