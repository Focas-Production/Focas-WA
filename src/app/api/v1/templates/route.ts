import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond'
import { serializeTemplate } from '@/lib/api/v1/templates'
import { requireApiKey } from '@/lib/auth/api-context'
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard'

/** GET /api/v1/templates — the approved templates, i.e. those that can be sent. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireApiKey(request, 'messages:send')
    const { data, error } = await supabase
      .from('message_templates')
      .select('*')
      .eq('account_id', accountId)
      .eq('status', 'APPROVED')
      .order('name')
    if (error) {
      console.error('[api/v1/templates] list failed:', error.message)
      return fail('internal', 'Internal server error', 500)
    }
    return ok((data ?? []).filter(isMessageTemplate).map(serializeTemplate))
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
