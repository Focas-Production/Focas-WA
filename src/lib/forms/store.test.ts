import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from '@/lib/test/memory-db'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { normalizeScreens } from './definition'
import {
  FormError, deleteForm, loadForm, publishForm, recordReply, retireForm, syncForms, unusableForms, type FormRow,
} from './store'

const meta = vi.hoisted(() => ({
  createMetaForm: vi.fn(), updateMetaForm: vi.fn(), publishMetaForm: vi.fn(),
  retireMetaForm: vi.fn(), deleteMetaForm: vi.fn(), listMetaForms: vi.fn(),
}))
vi.mock('./meta', () => meta)
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))

const ID = '11111111-1111-4111-8111-111111111111'
const SEND = '22222222-2222-4222-8222-222222222222'
const screens = normalizeScreens([
  { title: 'You', button: 'Send', fields: [{ type: 'text', label: 'Name' }, { type: 'radio', label: 'Course', options: ['CA', 'CMA'] }] },
])
let mem: ReturnType<typeof memoryDb>
let db: SupabaseClient
const form = (extra: Partial<FormRow> = {}): FormRow => {
  const row: FormRow = {
    id: ID, account_id: 'a1', name: 'Enquiry', category: 'OTHER', status: 'draft',
    screens, meta_flow_id: null, has_endpoint: false, ...extra,
  }
  mem.tables.wa_forms = [{ ...row }]
  return row
}
const stored = () => mem.tables.wa_forms[0]

beforeEach(() => {
  Object.values(meta).forEach((f) => f.mockReset())
  meta.createMetaForm.mockResolvedValue('900')
  mem = memoryDb()
  db = mem.client as unknown as SupabaseClient
  mem.tables.whatsapp_config = [{ account_id: 'a1', access_token: 'tok', waba_id: '444' }]
})

describe('publishing', () => {
  it('creates, fills in and publishes the form', async () => {
    await publishForm(db, form())
    expect(meta.updateMetaForm.mock.calls[0].slice(0, 2)).toEqual(['tok', '900'])
    expect(stored()).toMatchObject({ status: 'published', meta_flow_id: '900' })
  })
  it('continues with the same copy after a failure', async () => {
    meta.publishMetaForm.mockRejectedValueOnce(new Error('no'))
    await expect(publishForm(db, form())).rejects.toThrow('no')
    expect(stored()).toMatchObject({ status: 'draft', meta_flow_id: '900' })
    await publishForm(db, (await loadForm(db, 'a1', ID))!)
    expect(meta.createMetaForm).toHaveBeenCalledTimes(1)
    expect(stored().status).toBe('published')
  })
  it.each([
    ['published already', { status: 'published' as const }, 409],
    ['incomplete', { screens: [] }, 422],
    ['made elsewhere', { screens: null }, 422],
  ])('refuses a form that is %s', async (_n, extra, status) => {
    await expect(publishForm(db, form(extra))).rejects.toMatchObject({ status })
    expect(meta.createMetaForm).not.toHaveBeenCalled()
  })
  it('asks for a WhatsApp connection', async () => {
    mem.tables.whatsapp_config = []
    await expect(publishForm(db, form())).rejects.toBeInstanceOf(FormError)
  })
})

describe('retiring and deleting', () => {
  it('retires only published forms', async () => {
    await expect(retireForm(db, form())).rejects.toMatchObject({ status: 409 })
    await retireForm(db, form({ status: 'published', meta_flow_id: '900' }))
    expect(stored().status).toBe('retired')
  })
  it.each([['draft', 'deleteMetaForm'], ['published', 'retireMetaForm']] as const)('cleans up a %s form at WhatsApp', async (status, call) => {
    await deleteForm(db, form({ status, meta_flow_id: '900' }))
    expect(meta[call]).toHaveBeenCalledWith('tok', '900')
    expect(mem.tables.wa_forms).toEqual([])
  })
  it('deletes when it is gone at WhatsApp, keeps it on any other failure', async () => {
    meta.deleteMetaForm.mockRejectedValueOnce(Object.assign(new MetaApiError('down', {} as never), { code: 2 }))
    await expect(deleteForm(db, form({ meta_flow_id: '900' }))).rejects.toThrow()
    expect(mem.tables.wa_forms).toHaveLength(1)
    meta.deleteMetaForm.mockRejectedValueOnce(Object.assign(new MetaApiError('gone', {} as never), { code: 100 }))
    await deleteForm(db, form({ meta_flow_id: '900' }))
    expect(mem.tables.wa_forms).toEqual([])
  })
})

describe('syncing', () => {
  it('adds published forms, keeps our own questions and names, and is repeatable', async () => {
    form({ meta_flow_id: '900', name: 'Newer name' })
    meta.listMetaForms.mockResolvedValue([
      { id: '900', name: 'Old name', status: 'PUBLISHED', categories: ['SURVEY'] },
      { id: '901', name: 'Wati form', status: 'PUBLISHED', categories: ['SURVEY'], endpoint_uri: 'https://x' },
      { id: '902', name: 'Unfinished', status: 'DRAFT' },
      { id: '903', name: 'Odd', status: 'SOMETHING_NEW' },
    ])
    expect(await syncForms(db, 'a1', 'u1')).toEqual({ added: 1, updated: 1 })
    expect(stored()).toMatchObject({ name: 'Newer name', status: 'published', category: 'OTHER' })
    expect(mem.tables.wa_forms[1]).toMatchObject({ meta_flow_id: '901', category: 'SURVEY', has_endpoint: true })
    expect(await syncForms(db, 'a1', 'u1')).toEqual({ added: 0, updated: 0 })
  })
})

describe('answers', () => {
  const reply = (raw: object, extra = {}) => recordReply(db, {
    accountId: 'a1', contactId: 'c1', conversationId: 'v1', phone: '1', contactName: 'Asha',
    messageId: 'm1', receivedAt: '2026-01-01T00:00:00Z', responseJson: JSON.stringify(raw), ...extra,
  })
  beforeEach(() => {
    form({ status: 'published' })
    mem.tables.wa_form_sends = [{ id: SEND, form_id: ID, account_id: 'a1', contact_id: 'c1' }]
  })
  it('matches the send and stores readable answers, once', async () => {
    const raw = { flow_token: SEND, name: 'Asha', course: 'o1' }
    expect(await reply(raw)).toMatchObject({ sendId: SEND, answers: { name: 'Asha', course: 'CMA' } })
    await reply(raw)
    expect(mem.tables.wa_form_responses).toHaveLength(1)
  })
  it('does not accept a token sent to somebody else', async () => {
    expect(await reply({ flow_token: SEND, name: 'x' }, { contactId: 'c2' })).toBeNull()
    expect(await reply({ flow_token: SEND, form_id: ID, name: 'x' }, { contactId: 'c2' })).toMatchObject({ sendId: null })
  })
  it("never stores into another account's form", async () => {
    expect(await reply({ flow_token: SEND, form_id: ID, name: 'x' }, { accountId: 'a2' })).toBeNull()
    expect(mem.tables.wa_form_responses ?? []).toEqual([])
  })
  it.each(['not json', '[]', 'null', '5'])('ignores junk: %s', async (responseJson) => {
    expect(await reply({}, { responseJson })).toBeNull()
  })
})

it('names chatbot steps whose form cannot be sent', async () => {
  const step = (node_key: string, form_id: string) => ({ node_key, node_type: 'send_form', config: { form_id } })
  form({ status: 'published' })
  expect(await unusableForms(db, 'a1', [step('ok', ID), step('gone', SEND)])).toEqual(['gone'])
  expect(await unusableForms(db, 'a2', [step('other', ID)])).toEqual(['other'])
})
