import { NextResponse } from 'next/server'

import { requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireUuid, toCallErrorResponse } from '@/lib/calls/http'
import { getCallPermissionState, requestCallPermission } from '@/lib/calls/permission'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

/** GET /api/whatsapp/calls/permission?contact_id=…  (agent+) → CallPermissionState */
export async function GET(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const contactId = new URL(request.url).searchParams.get('contact_id')
    return NextResponse.json(
      await getCallPermissionState(supabaseAdmin(), {
        accountId,
        contactId: requireUuid(contactId, 'contact_id'),
      }),
    )
  } catch (err) {
    return toCallErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/calls/permission  (agent+) — ask the customer.
 * Body: { contact_id, body } (`body` is ignored when the template is used)
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`call:${userId}`, RATE_LIMITS.call)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    await requestCallPermission(supabaseAdmin(), {
      accountId,
      userId,
      contactId: requireUuid(body?.contact_id, 'contact_id'),
      body: body?.body,
    })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toCallErrorResponse(err)
  }
}
