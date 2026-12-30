import type { Contact } from '@/types'
import { recipientOf } from '@/lib/whatsapp/recipient'

type Shown = Partial<
  Pick<Contact, 'name' | 'phone' | 'wa_user_id' | 'wa_username' | 'instagram_username' | 'instagram_igsid' | 'messenger_psid'>
>

/** Phone number, or the WhatsApp @username of a customer who hides it. '' when neither is known. */
export function contactHandle(contact: Shown | null | undefined): string {
  return contact?.phone || (contact?.wa_username ? `@${contact.wa_username}` : '')
}

/** What to call a contact, '' when nothing is known. */
export function contactName(contact: Shown | null | undefined): string {
  return (
    contact?.name ||
    contactHandle(contact) ||
    (contact?.instagram_username ? `@${contact.instagram_username}` : '')
  )
}

/** Can be messaged and called on WhatsApp, number shown or not. */
export function isOnWhatsApp(contact: Shown | null | undefined): boolean {
  return recipientOf(contact) !== null
}

/** Reachable without a phone number, so the number isn't required. */
export function hasOtherChannel(contact: Shown | null | undefined): boolean {
  return Boolean(contact?.wa_user_id || contact?.instagram_igsid || contact?.messenger_psid)
}
