import { describe, expect, it } from 'vitest'
import { withE164 } from './deliver'

describe('withE164', () => {
  it.each([
    ['917305504500', '+917305504500'],
    ['+91 73055 04500', '+917305504500'],
    ['+6591234567', '+6591234567'],
    ['9876543210', null], // saved without a country code
    ['09876543210', null],
    ['', null],
    [null, null],
  ])('%j -> %j, leaving phone as it was', (phone, phone_e164) => {
    expect(withE164({ phone, text: 'Hi' })).toEqual({ phone, text: 'Hi', phone_e164 })
  })
  it('finds the number inside a ticket', () => {
    expect(withE164({ id: 't', contact: { phone: '917305504500' } })).toEqual({
      id: 't', contact: { phone: '917305504500', phone_e164: '+917305504500' },
    })
  })
  it('leaves events without a phone alone', () => {
    expect(withE164({ status: 'read' })).toEqual({ status: 'read' })
    expect(withE164(null)).toBeNull()
  })
})
