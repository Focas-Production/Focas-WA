import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond'
import { requireApiKey } from '@/lib/auth/api-context'

/** GET /api/v1/chatbots — the active chatbots, i.e. those that can be started. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireApiKey(request, 'messages:send')
    const { data, error } = await supabase
      .from('flows')
      .select('id, name, description')
      .eq('account_id', accountId)
      .eq('status', 'active')
      .order('name')
    if (error) {
      console.error('[api/v1/chatbots] list failed:', error.message)
      return fail('internal', 'Internal server error', 500)
    }
    return ok(data ?? [])
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
