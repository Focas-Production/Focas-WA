import { afterEach, describe, expect, it, vi } from 'vitest'

import { connectCall, getCallPermission, sendCallPermissionRequest } from './calling-api'
import { sendInteractiveObject, sendMediaMessage, sendReactionMessage, sendTemplateMessage, sendTextMessage } from './meta-api'
import { isBsuid, needsPhoneNumber, recipientAttempts, recipientField, recipientOf } from './recipient'

const ID = 'IN.1199669462526114'

describe('recipient', () => {
  it.each([[ID, true], ['US.ENT.118157992128', true], ['919800000000', false], ['+91 98000 00000', false],
    ['in.119', false], ['IN.', false], ['IN.1"),phone.neq.(', false], ['IN.' + '1'.repeat(129), false], ['', false], [null, false]])(
    'isBsuid(%s) is %s', (value, expected) => expect(isBsuid(value)).toBe(expected))

  it('uses the phone number when there is one, else the user id', () => {
    expect(recipientOf({ phone: '+91 98000 00000', wa_user_id: ID })).toBe('919800000000')
    expect(recipientOf({ phone: '', wa_user_id: ID })).toBe(ID)
    expect(recipientOf({ phone: '12', wa_user_id: ID })).toBe(ID)
    expect(recipientOf({ phone: '', wa_user_id: null })).toBeNull()
    expect(recipientOf(null)).toBeNull()
  })

  it('never tries other spellings of a user id', () => {
    expect(recipientAttempts(ID)).toEqual([ID])
    expect(recipientAttempts('919800000000').length).toBeGreaterThan(1)
  })

  it('knows that login codes need a phone number', () => {
    expect(needsPhoneNumber(ID, 'Authentication')).toBe(true)
    expect(needsPhoneNumber(ID, 'Marketing')).toBe(false)
    expect(needsPhoneNumber(ID, null)).toBe(false)
    expect(needsPhoneNumber('919800000000', 'AUTHENTICATION')).toBe(false)
  })
})

describe('what Meta receives', () => {
  afterEach(() => vi.unstubAllGlobals())
  const creds = { phoneNumberId: 'pn', accessToken: 't' }
  const fetchMock = () => {
    const f = vi.fn(async (..._args: [string, RequestInit]) =>
      Response.json({ messages: [{ id: 'wamid.1' }], calls: [{ id: 'c1' }], permission: { status: 'permanent' } }))
    vi.stubGlobal('fetch', f)
    return f
  }

  it.each([
    ['text', (to: string) => sendTextMessage({ ...creds, to, text: 'hi' })],
    ['media', (to: string) => sendMediaMessage({ ...creds, to, kind: 'image', link: 'https://x/y.jpg' })],
    ['template', (to: string) => sendTemplateMessage({ ...creds, to, templateName: 't' })],
    ['reaction', (to: string) => sendReactionMessage({ ...creds, to, targetMessageId: 'm', emoji: '👍' })],
    ['interactive', (to: string) => sendInteractiveObject({ ...creds, to, interactive: {} })],
    ['call request', (to: string) => sendCallPermissionRequest({ ...creds, to, body: 'call?' })],
    ['call', (to: string) => connectCall({ ...creds, to, offerSdp: 'v=0', reference: 'r' })],
  ])('%s: `to` for a number, `recipient` for a user id, never both', async (_name, send) => {
    const f = fetchMock()
    await send('919800000000')
    await send(ID)
    const [byPhone, byId] = f.mock.calls.map((c) => JSON.parse(String(c[1].body)))
    expect(byPhone.to).toBe('919800000000')
    expect(byPhone).not.toHaveProperty('recipient')
    expect(byId.recipient).toBe(ID)
    expect(byId).not.toHaveProperty('to')
    expect(recipientField(ID)).toEqual({ recipient: ID })
  })

  it('asks for call permission by user id', async () => {
    const f = fetchMock()
    await getCallPermission({ ...creds, to: ID })
    await getCallPermission({ ...creds, to: '919800000000' })
    expect(f.mock.calls[0][0]).toContain(`call_permissions?recipient=${ID}`)
    expect(f.mock.calls[1][0]).toContain('call_permissions?user_wa_id=919800000000')
  })
})
