import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { formErrorResponse } from '@/lib/forms/api'
import { syncForms } from '@/lib/forms/store'

export const maxDuration = 60

/** Lists Flows made in WhatsApp Manager or another tool, and refreshes states. */
export async function POST() {
  try {
    const { accountId, userId } = await requireRole('agent')
    return NextResponse.json(await syncForms(supabaseAdmin(), accountId, userId))
  } catch (err) {
    return formErrorResponse(err)
  }
}
