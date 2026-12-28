import type { SupabaseClient } from '@supabase/supabase-js'

export interface CallingFlags {
  is_coexistence: boolean | null
  calling_enabled: boolean
}

/**
 * Calling is offered only when Meta has positively told us the number is
 * NOT also in the WhatsApp Business app. Unknown (null) counts as no.
 */
export function isCallingAvailable(flags: CallingFlags | null | undefined): boolean {
  return flags?.is_coexistence === false
}

export function isCallingOn(flags: CallingFlags | null | undefined): boolean {
  return isCallingAvailable(flags) && flags?.calling_enabled === true
}

/**
 * Record the number's coexistence state after it is saved or re-checked.
 * Calling is switched off when the number is coexistence or was changed.
 *
 * Best-effort and separate from the main config save, so connecting
 * WhatsApp keeps working even if migration 059 isn't applied yet.
 */
export async function saveCoexistenceFlag(
  db: SupabaseClient,
  args: { accountId: string; coexistence: boolean; numberChanged: boolean },
): Promise<void> {
  const { error } = await db
    .from('whatsapp_config')
    .update({
      is_coexistence: args.coexistence,
      ...(args.coexistence || args.numberChanged ? { calling_enabled: false } : {}),
    })
    .eq('account_id', args.accountId)
  if (error) {
    console.warn('[calling] could not save coexistence flag:', error.message)
  }
}
