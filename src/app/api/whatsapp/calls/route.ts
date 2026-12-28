import { NextResponse } from 'next/server'

import { requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireUuid, toCallErrorResponse } from '@/lib/calls/http'
import { placeCall } from '@/lib/calls/outbound'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

/**
 * POST /api/whatsapp/calls  (agent+) — call a customer.
 * Body: { contact_id, sdp } (the browser's WebRTC offer) → { id }
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`call:${userId}`, RATE_LIMITS.call)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const result = await placeCall(supabaseAdmin(), {
      accountId,
      userId,
      contactId: requireUuid(body?.contact_id, 'contact_id'),
      sdp: body?.sdp,
    })
    return NextResponse.json(result)
  } catch (err) {
    return toCallErrorResponse(err)
  }
}
