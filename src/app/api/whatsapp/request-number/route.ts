import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requestPhoneNumber } from '@/lib/whatsapp/request-number'
import { SendMessageError } from '@/lib/whatsapp/send-message'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** POST /api/whatsapp/request-number  (agent+)  Body: { contact_id, text } */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    if (typeof body?.contact_id !== 'string' || !UUID.test(body.contact_id)) {
      return NextResponse.json({ error: 'contact_id is invalid' }, { status: 400 })
    }
    await requestPhoneNumber(supabaseAdmin(), {
      accountId,
      contactId: body.contact_id,
      text: body.text,
    })
    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof SendMessageError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
