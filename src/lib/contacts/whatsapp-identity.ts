import type { SupabaseClient } from '@supabase/supabase-js'

import {
  findExistingContact,
  isUniqueViolation,
  matchContactByPhone,
  type ExistingContact,
  type PhoneMatch,
} from '@/lib/contacts/dedupe'
import { normalizePhone, phonesMatch } from '@/lib/whatsapp/phone-utils'
import { isBsuid } from '@/lib/whatsapp/recipient'

/**
 * Finding the contact behind a WhatsApp event.
 *
 * Meta names a customer by phone number, by business-scoped user id (BSUID),
 * or both; a customer with a username may stop showing the number at any time.
 * So both are kept on the contact (migration 068) and either one finds it.
 */

export interface WhatsAppIdentity {
  phone?: string | null
  /** Business-scoped user id (BSUID). */
  userId?: string | null
  username?: string | null
}

export interface ContactOutcome {
  contact: ExistingContact
  wasCreated: boolean
}

/** Before migration 068 the columns don't exist: work by phone, as before. */
function isMissingColumn(error: { code?: string }): boolean {
  return error.code === '42703' || error.code === 'PGRST204'
}

async function findByUserId(
  db: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<{ contact: ExistingContact | null; supported: boolean }> {
  const { data, error } = await db
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('wa_user_id', userId)
    .limit(1)
  if (error) {
    const supported = !isMissingColumn(error)
    console.error(
      supported
        ? `[whatsapp-identity] lookup by user id failed: ${error.message}`
        : '[whatsapp-identity] migration 068 is missing; customers without a phone number cannot be matched',
    )
    return { contact: null, supported }
  }
  return { contact: (data?.[0] as ExistingContact | undefined) ?? null, supported: true }
}

/**
 * The contact with this phone number or BSUID, exactly as given to the public
 * API: a leading "+" matters, see `matchContactByPhone`.
 */
export async function findContactByRecipient(
  db: SupabaseClient,
  accountId: string,
  recipient: string,
): Promise<PhoneMatch> {
  return isBsuid(recipient)
    ? { contact: (await findByUserId(db, accountId, recipient)).contact, missingCountryCode: false }
    : matchContactByPhone(db, accountId, recipient)
}

/** Update a contact; false when another contact already has that number or id. */
async function patchContact(
  db: SupabaseClient,
  contactId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  const { error } = await db
    .from('contacts')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', contactId)
  if (!error) return true
  if (!isUniqueViolation(error)) {
    console.error('[whatsapp-identity] contact update failed:', error.message)
  }
  return false
}

async function mergeContacts(
  db: SupabaseClient,
  accountId: string,
  keepId: string,
  dropId: string,
): Promise<boolean> {
  const { data, error } = await db.rpc('merge_contacts', {
    p_account_id: accountId,
    p_keep_id: keepId,
    p_drop_id: dropId,
  })
  if (error) console.error('[whatsapp-identity] merging contacts failed:', error.message)
  return !error && data === true
}

interface ResolveArgs {
  accountId: string
  /** Stored as the creator: NOT NULL, and nobody is logged in here. */
  ownerUserId: string
  identity: WhatsAppIdentity
  /** Replaces the stored name when given. */
  name?: string | null
}

/**
 * The contact for an identity, brought up to date: a newly seen number, id or
 * username is saved, and when the number and the id belong to two contacts
 * (someone first wrote with the number hidden) the two become one.
 */
export async function findWhatsAppContact(
  db: SupabaseClient,
  args: Omit<ResolveArgs, 'ownerUserId'>,
): Promise<ExistingContact | null> {
  return (await locate(db, args)).contact
}

async function locate(db: SupabaseClient, args: Omit<ResolveArgs, 'ownerUserId'>) {
  const { accountId, identity } = args
  const phone = normalizePhone(identity.phone ?? '')
  const name = args.name?.trim() || null
  let userId = isBsuid(identity.userId) ? identity.userId : null

  let byUser: ExistingContact | null = null
  if (userId) {
    const found = await findByUserId(db, accountId, userId)
    byUser = found.contact
    if (!found.supported) userId = null
  }

  let byPhone: ExistingContact | null = null
  if (phone) {
    byPhone =
      byUser && phonesMatch(byUser.phone, phone)
        ? byUser
        : await findExistingContact(db, accountId, phone)
    // Only the last 8 digits agree, and Meta says it's someone else.
    if (
      byPhone && userId && byPhone.wa_user_id && byPhone.wa_user_id !== userId &&
      normalizePhone(byPhone.phone) !== phone
    ) {
      byPhone = null
    }
  }

  let linkUserId = userId
  if (byUser && byPhone && byUser.id !== byPhone.id) {
    const free = normalizePhone(byUser.phone)
      ? // Both have a number: two contacts. The id follows the number in use now.
        await patchContact(db, byUser.id, { wa_user_id: null })
      : await mergeContacts(db, accountId, byPhone.id, byUser.id)
    if (!free) linkUserId = null
  }

  const contact = byPhone ?? byUser
  if (contact) {
    const patch: Record<string, unknown> = {}
    if (linkUserId && contact.wa_user_id !== linkUserId) patch.wa_user_id = linkUserId
    if (userId && identity.username && contact.wa_username !== identity.username) {
      patch.wa_username = identity.username
    }
    if (phone && !byPhone) patch.phone = phone
    if (name && name !== contact.name) patch.name = name
    if (Object.keys(patch).length > 0 && (await patchContact(db, contact.id, patch))) {
      return { contact: { ...contact, ...patch } as ExistingContact, phone, userId, name }
    }
  }
  return { contact, phone, userId, name }
}

/** `findWhatsAppContact`, creating the contact when there is none. */
export async function resolveWhatsAppContact(
  db: SupabaseClient,
  args: ResolveArgs,
): Promise<ContactOutcome | null> {
  const { contact, phone, userId, name } = await locate(db, args)
  if (contact) return { contact, wasCreated: false }

  const username = args.identity.username
  const { data, error } = await db
    .from('contacts')
    .insert({
      account_id: args.accountId,
      user_id: args.ownerUserId,
      phone,
      name: name || (username && `@${username}`) || phone || 'WhatsApp customer',
      ...(userId && { wa_user_id: userId, wa_username: username || null }),
    })
    .select()
    .single()
  if (!error && data) return { contact: data as ExistingContact, wasCreated: true }

  // Another delivery created it in between; the unique index refused ours.
  if (isUniqueViolation(error)) {
    const raced = await locate(db, args)
    if (raced.contact) return { contact: raced.contact, wasCreated: false }
  }
  console.error('[whatsapp-identity] contact create failed:', error?.message)
  return null
}

/**
 * Save the BSUID Meta reports for a number we messaged, so the contact is
 * still found once that customer hides the number. One update, usually of
 * zero rows: this runs for every delivered message of a campaign.
 */
export async function rememberUserId(
  db: SupabaseClient,
  args: { accountId: string; phone: string; userId: string },
): Promise<void> {
  const phone = normalizePhone(args.phone)
  if (!phone || !isBsuid(args.userId)) return
  const { error } = await db
    .from('contacts')
    .update({ wa_user_id: args.userId })
    .eq('account_id', args.accountId)
    .eq('phone_normalized', phone)
    .or(`wa_user_id.is.null,wa_user_id.neq."${args.userId}"`)
  if (!error || isMissingColumn(error)) return
  if (isUniqueViolation(error)) {
    // Another contact has the id, e.g. one made while the number was hidden.
    await findWhatsAppContact(db, {
      accountId: args.accountId,
      identity: { phone, userId: args.userId },
    })
    return
  }
  console.error('[whatsapp-identity] saving a user id failed:', error.message)
}

export interface NumberChange {
  oldPhone?: string | null
  oldUserId?: string | null
  /** Missing when the customer hides the new number. */
  newPhone?: string | null
  newUserId?: string | null
}

/**
 * A customer moved to another phone number. Meta gives them a new BSUID too.
 * The old number may soon belong to a stranger, so it is never kept as the
 * contact's number; a note records it.
 */
export async function applyNumberChange(
  db: SupabaseClient,
  args: { accountId: string; ownerUserId: string; change: NumberChange },
): Promise<void> {
  const { accountId, ownerUserId, change } = args
  const newPhone = normalizePhone(change.newPhone ?? '')
  let newUserId = isBsuid(change.newUserId) ? change.newUserId : null
  if (!newPhone && !newUserId) return

  let contact: ExistingContact | null = null
  let holder: ExistingContact | null = null
  if (isBsuid(change.oldUserId)) {
    contact = (await findByUserId(db, accountId, change.oldUserId)).contact
  }
  if (!contact && change.oldPhone) {
    contact = await findExistingContact(db, accountId, change.oldPhone)
  }
  if (!contact) return
  if (newUserId) {
    const found = await findByUserId(db, accountId, newUserId)
    holder = found.contact
    if (!found.supported) newUserId = null
  }
  // Without migration 068 a hidden number leaves nothing to reach them by.
  if (!newPhone && !newUserId) return
  // Meta repeats webhooks: already done.
  if (holder?.id === contact.id && normalizePhone(contact.phone) === newPhone) return

  const byNewPhone = newPhone ? await findExistingContact(db, accountId, newPhone) : null
  const others = [holder, byNewPhone].filter((c) => c && c.id !== contact.id) as ExistingContact[]
  for (const other of others) {
    if (normalizePhone(other.phone)) {
      // They already have a contact under the new number; leave both as they are.
      if (newUserId && other.wa_user_id !== newUserId) {
        await patchContact(db, other.id, { wa_user_id: newUserId })
      }
      return
    }
    if (!(await mergeContacts(db, accountId, contact.id, other.id))) return
  }

  const oldPhone = normalizePhone(contact.phone)
  const patch = { phone: newPhone, ...(newUserId && { wa_user_id: newUserId }) }
  if (!(await patchContact(db, contact.id, patch))) return
  if (oldPhone === newPhone) return
  const { error } = await db.from('contact_notes').insert({
    account_id: accountId,
    contact_id: contact.id,
    user_id: ownerUserId,
    note_text: [
      `WhatsApp: this customer changed their phone number${newPhone ? ` to ${newPhone}` : ' and hides the new one'}.`,
      oldPhone && `Old number: ${oldPhone}.`,
    ]
      .filter(Boolean)
      .join(' '),
  })
  if (error) console.error('[whatsapp-identity] number change note failed:', error.message)
}
