import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createFakeDb, type FakeDb } from './fake-db'

const h = vi.hoisted(() => ({
  sendTemplateMessage: vi.fn(),
  chargeTemplateSend: vi.fn(),
  refundTemplateCharge: vi.fn(),
  stampChargeReference: vi.fn(),
}))

vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTemplateMessage: h.sendTemplateMessage }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => `plain:${s}` }))
vi.mock('@/lib/wallet/wallet', () => ({
  getTemplateCharge: async () => ({ category: 'utility', pricePaise: 12 }),
  chargeTemplateSend: h.chargeTemplateSend,
  refundTemplateCharge: h.refundTemplateCharge,
  stampChargeReference: h.stampChargeReference,
}))

import { sendHighPriorityAlert } from './alert'

const ACCOUNT = 'acct-1'
const SETTINGS = { alertPhone: '+919999900000', templateName: 'ticket_high_alert', templateLanguage: 'en' }
const DETAILS = {
  studentName: 'Pradeep',
  studentPhone: '+917305568390',
  category: 'payment',
  summary: 'Wants to pay\n2nd installment today',
  latestMessage: 'Can I pay 2nd due amount today?',
}

let db: FakeDb
const asClient = () => db as unknown as SupabaseClient

beforeEach(() => {
  vi.clearAllMocks()
  db = createFakeDb({
    whatsapp_config: [{ account_id: ACCOUNT, phone_number_id: 'pn-1', access_token: 'enc' }],
    message_templates: [
      {
        account_id: ACCOUNT,
        name: 'ticket_high_alert',
        language: 'en',
        body_text: 'High priority: {{1}} ({{2}}) - {{3}}: {{4}}',
      },
    ],
  })
  h.sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.1' })
  h.chargeTemplateSend.mockResolvedValue(undefined)
})

describe('sendHighPriorityAlert', () => {
  it('sends the template to the staff number with params matching the body', async () => {
    const id = await sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)
    expect(id).toBe('wamid.1')
    const call = h.sendTemplateMessage.mock.calls[0][0]
    expect(call.to).toBe('919999900000')
    expect(call.to).not.toContain('7305568390') // never the student
    expect(call.templateName).toBe('ticket_high_alert')
    expect(call.accessToken).toBe('plain:enc')
    // 4 variables in the body → exactly 4 params, newlines flattened.
    expect(call.messageParams.body).toEqual([
      'Pradeep',
      '+917305568390',
      'payment',
      'Wants to pay 2nd installment today',
    ])
  })

  it('charges the wallet, then stamps the charge with the wamid', async () => {
    await sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)
    expect(h.chargeTemplateSend).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'automation', sourceRef: 'ticket-alert', pricePaise: 12 }),
    )
    const ref = h.chargeTemplateSend.mock.calls[0][0].reference
    expect(h.stampChargeReference).toHaveBeenCalledWith(ref, 'wamid.1')
    expect(h.refundTemplateCharge).not.toHaveBeenCalled()
  })

  it('refunds the wallet when Meta rejects the send', async () => {
    h.sendTemplateMessage.mockRejectedValue(new Error('(#132001) Template name does not exist'))
    await expect(sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)).rejects.toThrow(
      /132001/,
    )
    const ref = h.chargeTemplateSend.mock.calls[0][0].reference
    expect(h.refundTemplateCharge).toHaveBeenCalledWith(ref, expect.any(String))
  })

  it('does not send when the wallet balance is too low', async () => {
    h.chargeTemplateSend.mockRejectedValue(new Error('Insufficient wallet balance'))
    await expect(sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)).rejects.toThrow(
      /Insufficient/,
    )
    expect(h.sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('fails clearly when the template is not synced / wrong language', async () => {
    await expect(
      sendHighPriorityAlert(asClient(), ACCOUNT, { ...SETTINGS, templateLanguage: 'en_US' }, DETAILS),
    ).rejects.toThrow(/not found/)
    expect(h.chargeTemplateSend).not.toHaveBeenCalled()
  })

  it('fails clearly when the alert number is invalid', async () => {
    await expect(
      sendHighPriorityAlert(asClient(), ACCOUNT, { ...SETTINGS, alertPhone: '12' }, DETAILS),
    ).rejects.toThrow(/not a valid number/)
    expect(h.chargeTemplateSend).not.toHaveBeenCalled()
  })

  it('fails clearly when WhatsApp is not connected', async () => {
    db.tables.whatsapp_config = []
    await expect(sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)).rejects.toThrow(
      /not configured/,
    )
  })

  it('sends no body params for a template without variables', async () => {
    db.tables.message_templates[0].body_text = 'A high priority student message is waiting.'
    await sendHighPriorityAlert(asClient(), ACCOUNT, SETTINGS, DETAILS)
    expect(h.sendTemplateMessage.mock.calls[0][0].messageParams.body).toEqual([])
  })
})
