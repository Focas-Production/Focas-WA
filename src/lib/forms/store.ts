/** Server side of WhatsApp Flows ("forms"): publishing, syncing, answers. */

import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import {
  FORM_CATEGORIES,
  FORM_NAME_MAX,
  describeAnswers,
  formProblems,
  parseReply,
  readAnswers,
  toFlowJson,
  type FormCategory,
  type FormScreen,
  type FormStatus,
} from './definition'
import {
  createMetaForm,
  deleteMetaForm,
  listMetaForms,
  publishMetaForm,
  retireMetaForm,
  updateMetaForm,
} from './meta'

export interface FormRow {
  id: string
  account_id: string
  name: string
  category: FormCategory
  status: FormStatus
  screens: FormScreen[] | null
  meta_flow_id: string | null
  has_endpoint: boolean
}

export const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** Something the person can fix; `message` is shown to them. */
export class FormError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

export async function loadForm(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<FormRow | null> {
  if (!UUID.test(id)) return null
  const { data, error } = await db
    .from('wa_forms')
    .select('*')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as FormRow | null
}

async function connection(db: SupabaseClient, accountId: string) {
  const { data, error } = await db
    .from('whatsapp_config')
    .select('access_token, waba_id')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data?.access_token || !data.waba_id) {
    throw new FormError('Connect WhatsApp in Settings first, including the WhatsApp Business Account ID.')
  }
  return { token: decrypt(data.access_token as string), wabaId: data.waba_id as string }
}

const save = async (db: SupabaseClient, form: FormRow, patch: Partial<FormRow>) => {
  const { error } = await db
    .from('wa_forms')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', form.id)
    .eq('account_id', form.account_id)
  if (error) throw new Error(error.message)
}

/** Sends the form to WhatsApp and makes it usable. It can't be edited afterwards. */
export async function publishForm(db: SupabaseClient, form: FormRow): Promise<void> {
  if (form.status !== 'draft') throw new FormError('Only a draft can be published.', 409)
  if (!form.screens || formProblems(form.screens).length > 0) {
    throw new FormError("The form isn't complete yet. Fix the marked problems first.", 422)
  }
  const { token, wabaId } = await connection(db, form.account_id)
  let flowId = form.meta_flow_id
  if (!flowId) {
    flowId = await createMetaForm(token, wabaId, form)
    // Stored at once: if a later call fails, trying again continues with
    // this one instead of leaving another copy at WhatsApp.
    await save(db, form, { meta_flow_id: flowId })
  }
  await updateMetaForm(token, flowId, { ...form, json: toFlowJson(form.screens, form.id) })
  await publishMetaForm(token, flowId)
  await save(db, form, { status: 'published' })
}

export async function retireForm(db: SupabaseClient, form: FormRow): Promise<void> {
  if (form.status !== 'published' || !form.meta_flow_id) {
    throw new FormError('Only a published form can be retired.', 409)
  }
  const { token } = await connection(db, form.account_id)
  await retireMetaForm(token, form.meta_flow_id)
  await save(db, form, { status: 'retired' })
}

/** Removes the form, its answers, and what WhatsApp lets us remove there. */
export async function deleteForm(db: SupabaseClient, form: FormRow): Promise<void> {
  if (form.meta_flow_id && form.status !== 'retired') {
    try {
      const { token } = await connection(db, form.account_id)
      if (form.status === 'draft') await deleteMetaForm(token, form.meta_flow_id)
      else await retireMetaForm(token, form.meta_flow_id)
    } catch (err) {
      // Already gone there, or WhatsApp was disconnected: nothing to clean up.
      const gone = err instanceof FormError || (err instanceof MetaApiError && [100, 803].includes(err.code ?? 0))
      if (!gone) throw err
    }
  }
  const { error } = await db
    .from('wa_forms')
    .delete()
    .eq('id', form.id)
    .eq('account_id', form.account_id)
  if (error) throw new Error(error.message)
}

const STATUS: Record<string, FormStatus> = {
  DRAFT: 'draft',
  PUBLISHED: 'published',
  THROTTLED: 'published',
  DEPRECATED: 'retired',
  BLOCKED: 'retired',
}

/** Lists forms made elsewhere (WhatsApp Manager, Wati) and refreshes states. */
export async function syncForms(
  db: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<{ added: number; updated: number }> {
  const { token, wabaId } = await connection(db, accountId)
  const [remote, local] = await Promise.all([
    listMetaForms(token, wabaId),
    db.from('wa_forms').select('*').eq('account_id', accountId).not('meta_flow_id', 'is', null),
  ])
  if (local.error) throw new Error(local.error.message)
  const known = new Map((local.data as FormRow[]).map((f) => [f.meta_flow_id, f]))
  const fresh: object[] = []
  let updated = 0
  for (const r of remote) {
    const status = STATUS[r.status]
    if (!status) continue
    const name = (r.name || r.id).slice(0, FORM_NAME_MAX)
    const category = FORM_CATEGORIES.find((c) => r.categories?.includes(c)) ?? 'OTHER'
    const has_endpoint = !!r.endpoint_uri
    const mine = known.get(String(r.id))
    if (!mine) {
      // Someone else's unfinished form can't be edited or sent from here.
      if (status === 'published') {
        fresh.push({
          account_id: accountId, user_id: userId, meta_flow_id: String(r.id),
          name, category, status, has_endpoint,
        })
      }
    } else if (
      mine.status !== status ||
      (!mine.screens && (mine.name !== name || mine.category !== category || mine.has_endpoint !== has_endpoint))
    ) {
      // Our own drafts may be ahead of WhatsApp; only their state is taken over.
      await save(db, mine, mine.screens ? { status } : { status, name, category, has_endpoint })
      updated += 1
    }
  }
  if (fresh.length > 0) {
    const { error } = await db
      .from('wa_forms')
      .upsert(fresh, { onConflict: 'account_id,meta_flow_id', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }
  return { added: fresh.length, updated }
}

export interface StoredReply {
  sendId: string | null
  answers: Record<string, string>
  text: string
}

/**
 * Stores an inbound form. Null when it belongs to no form of this account.
 * Everything in it comes from the customer's phone, so ids are only trusted
 * within the account, and the token only for the contact it was sent to.
 */
export async function recordReply(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string
    conversationId: string
    phone: string | null
    contactName: string | null
    messageId: string
    receivedAt: string
    responseJson: unknown
  },
): Promise<StoredReply | null> {
  const reply = parseReply(args.responseJson)
  if (!reply) return null
  let sendId: string | null = null
  let formId = reply.formId
  if (reply.token && UUID.test(reply.token)) {
    const { data } = await db
      .from('wa_form_sends')
      .select('id, form_id')
      .eq('id', reply.token)
      .eq('account_id', args.accountId)
      .eq('contact_id', args.contactId)
      .maybeSingle()
    if (data) {
      sendId = data.id as string
      formId = data.form_id as string
    }
  }
  const form = formId ? await loadForm(db, args.accountId, formId) : null
  if (!form) return null
  const answers = readAnswers(form.screens, reply.raw)
  const { error } = await db.from('wa_form_responses').upsert(
    {
      account_id: args.accountId,
      form_id: form.id,
      send_id: sendId,
      contact_id: args.contactId,
      conversation_id: args.conversationId,
      phone: args.phone,
      contact_name: args.contactName,
      answers,
      message_id: args.messageId,
      created_at: args.receivedAt,
    },
    { onConflict: 'account_id,message_id', ignoreDuplicates: true },
  )
  if (error) console.error('[forms] storing a response failed:', error.message)
  return { sendId, answers, text: describeAnswers(form.name, form.screens, answers) }
}

/** Names of forms used by chatbot steps that can't be sent (any more). */
export async function unusableForms(
  db: SupabaseClient,
  accountId: string,
  nodes: { node_key: string; node_type: string; config: Record<string, unknown> }[],
): Promise<string[]> {
  const used = nodes.filter((n) => n.node_type === 'send_form' && UUID.test(String(n.config.form_id)))
  if (used.length === 0) return []
  const { data, error } = await db
    .from('wa_forms')
    .select('id')
    .eq('account_id', accountId)
    .eq('status', 'published')
    .in('id', used.map((n) => n.config.form_id as string))
  if (error) throw new Error(error.message)
  const ready = new Set((data ?? []).map((f) => f.id as string))
  return used.filter((n) => !ready.has(n.config.form_id as string)).map((n) => n.node_key)
}
