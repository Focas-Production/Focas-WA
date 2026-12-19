import { describe, expect, it } from 'vitest'
import { isIgnoredPhone, parseIgnorePhones } from './ignore-phones'

describe('parseIgnorePhones', () => {
  it('accepts any formatting and separators', () => {
    expect(parseIgnorePhones('+91 98400 12345, 9876543210;(91) 912-345-6789\n919000000001')).toEqual([
      '919840012345', '9876543210', '919123456789', '919000000001',
    ])
  })
  it('empty / unset → nothing ignored', () => {
    expect(parseIgnorePhones(undefined)).toEqual([])
    expect(parseIgnorePhones('')).toEqual([])
    expect(parseIgnorePhones(' , ,')).toEqual([])
  })
  it('drops too-short entries so a typo cannot match everyone', () => {
    expect(parseIgnorePhones('91, 12345, 9876543210')).toEqual(['9876543210'])
  })
})

describe('isIgnoredPhone', () => {
  const list = parseIgnorePhones('+919840012345, 9876543210')

  it('exact match in any format', () => {
    expect(isIgnoredPhone('+91 98400 12345', list)).toBe(true)
    expect(isIgnoredPhone('919840012345', list)).toBe(true)
  })
  it('national number in env matches the full WhatsApp number', () => {
    expect(isIgnoredPhone('919876543210', list)).toBe(true)
  })
  it('full number in env matches a national-only contact phone', () => {
    expect(isIgnoredPhone('9840012345', list)).toBe(true)
  })
  it('other students are not ignored', () => {
    expect(isIgnoredPhone('919840220690', list)).toBe(false)
    expect(isIgnoredPhone('449876543210', [ '919876543210' ])).toBe(false) // same last 10, other country
    expect(isIgnoredPhone('', list)).toBe(false)
    expect(isIgnoredPhone(null, list)).toBe(false)
  })
  it('empty list ignores no one', () => {
    expect(isIgnoredPhone('919840012345', [])).toBe(false)
  })
})
