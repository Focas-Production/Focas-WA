import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import type { GoogleKey } from './sheets'

/** The account's Google service account. Needs the service-role client. */
export async function loadGoogleKey(db: SupabaseClient, accountId: string): Promise<GoogleKey> {
  const { data, error } = await db
    .from('google_connections')
    .select('client_email, private_key')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('Google Sheets is not connected (Settings → Google Sheets)')
  return { client_email: data.client_email as string, private_key: decrypt(data.private_key as string) }
}
