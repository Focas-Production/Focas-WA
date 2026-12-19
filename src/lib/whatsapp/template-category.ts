// Optional guard for API template sends: the caller states which Meta
// category the template must be in (`template.require_category`), and the
// send is refused — before any contact is created or the wallet charged —
// when the account's template is in a different one.
//
// Why: a template can be re-categorised by Meta (e.g. Utility → Marketing)
// after approval. An integration that must only ever send Utility messages
// (staff ticket alerts) asks for this check instead of trusting the name.

import type { SupabaseClient } from '@supabase/supabase-js'
import { SendMessageError } from './send-message'

const CATEGORIES = ['utility', 'marketing', 'authentication'] as const
export type TemplateCategory = (typeof CATEGORIES)[number]

/** Parse the caller's value. `undefined`/`null` = no check requested. */
export function parseRequiredCategory(value: unknown): TemplateCategory | null {
  if (value === undefined || value === null) return null
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if ((CATEGORIES as readonly string[]).includes(v)) return v as TemplateCategory
  throw new SendMessageError(
    'bad_request',
    `template.require_category must be one of: ${CATEGORIES.join(', ')}`,
    400,
  )
}

/**
 * Throws a 400 unless the account's template `name`/`language` exists
 * locally and is in `required`. Same lookup key as the send core
 * (language defaults to en_US).
 */
export async function assertTemplateCategory(
  db: SupabaseClient,
  accountId: string,
  name: string,
  language: string | null | undefined,
  required: TemplateCategory,
): Promise<void> {
  const lang = language || 'en_US'
  const { data, error } = await db
    .from('message_templates')
    .select('category')
    .eq('account_id', accountId)
    .eq('name', name)
    .eq('language', lang)
    .maybeSingle<{ category: string | null }>()
  if (error) throw error
  if (!data) {
    throw new SendMessageError(
      'template_not_found',
      `Template "${name}" (${lang}) is not in this account — create it or run "Sync from Meta" in Settings → Templates`,
      400,
    )
  }
  const actual = String(data.category ?? '').toLowerCase()
  if (actual !== required) {
    throw new SendMessageError(
      'template_category_mismatch',
      `Template "${name}" is ${actual || 'uncategorised'}, but ${required} is required — nothing was sent`,
      400,
    )
  }
}
