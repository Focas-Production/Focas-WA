import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { CALL_ACTIONS, performCallAction, type CallAction } from '@/lib/calls/actions'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * POST /api/whatsapp/calls/{id}  (agent+)
 * Body: { action: 'claim'|'release'|'pre_accept'|'accept'|'reject'|'end'|'get_answer', sdp? }
 * `claim` returns { sdp_offer }, `get_answer` { sdp_answer }; see performCallAction for the flow.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    const action = body?.action as CallAction
    if (!UUID.test(id) || !CALL_ACTIONS.includes(action)) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }

    const result = await performCallAction(supabaseAdmin(), {
      accountId,
      userId,
      callId: id,
      action,
      sdp: body.sdp,
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status })
    }
    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}
