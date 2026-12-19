import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { assertTemplateCategory, parseRequiredCategory } from './template-category'

function dbWith(row: { category: string | null } | null, seen: Record<string, unknown> = {}) {
  const q = {
    select: () => q,
    eq: (col: string, val: unknown) => ((seen[col] = val), q),
    maybeSingle: async () => ({ data: row, error: null }),
  }
  return { from: () => q } as unknown as SupabaseClient
}

describe('parseRequiredCategory', () => {
  it('no value → no check', () => {
    expect(parseRequiredCategory(undefined)).toBeNull()
    expect(parseRequiredCategory(null)).toBeNull()
  })
  it('any case', () => {
    expect(parseRequiredCategory('UTILITY')).toBe('utility')
    expect(parseRequiredCategory(' Utility ')).toBe('utility')
  })
  it('rejects junk with a 400', () => {
    expect(() => parseRequiredCategory('promo')).toThrow(/must be one of/)
    expect(() => parseRequiredCategory(5)).toThrow(/must be one of/)
  })
})

describe('assertTemplateCategory', () => {
  it('passes for a Utility template (stored capitalised)', async () => {
    const seen: Record<string, unknown> = {}
    await expect(assertTemplateCategory(dbWith({ category: 'Utility' }, seen), 'a1', 'ticket_alert', null, 'utility')).resolves.toBeUndefined()
    expect(seen).toMatchObject({ account_id: 'a1', name: 'ticket_alert', language: 'en_US' })
  })
  it('refuses a Marketing template', async () => {
    await expect(assertTemplateCategory(dbWith({ category: 'Marketing' }), 'a1', 't', 'en', 'utility'))
      .rejects.toMatchObject({ code: 'template_category_mismatch', status: 400 })
  })
  it('refuses an unknown template', async () => {
    await expect(assertTemplateCategory(dbWith(null), 'a1', 't', 'en', 'utility'))
      .rejects.toMatchObject({ code: 'template_not_found', status: 400 })
  })
})
