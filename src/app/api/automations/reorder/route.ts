import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_RULES = 1000

/** PUT { ids } — save the order rules run in. Unknown ids are ignored. */
export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    const ids: unknown = body?.ids
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > MAX_RULES ||
      ids.some((id) => typeof id !== 'string' || !UUID.test(id)) ||
      new Set(ids).size !== ids.length
    ) {
      return NextResponse.json({ error: 'ids must be a list of unique rule ids' }, { status: 400 })
    }
    const { error } = await supabaseAdmin().rpc('reorder_automations', {
      p_account_id: accountId,
      p_ids: ids,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
