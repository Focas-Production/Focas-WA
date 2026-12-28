import { NextResponse } from 'next/server'

import { requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isCallingAvailable, type CallingFlags } from '@/lib/calls/eligibility'
import { toCallErrorResponse } from '@/lib/calls/http'
import { CallError } from '@/lib/calls/outbound'
import {
  callingErrorMessage,
  createPermissionTemplate,
  getPermissionTemplate,
  PERMISSION_TEMPLATE,
} from '@/lib/whatsapp/calling-api'
import { decrypt } from '@/lib/whatsapp/encryption'

async function loadWaba(accountId: string) {
  const { data } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('waba_id, access_token, is_coexistence, calling_enabled')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!isCallingAvailable(data as CallingFlags | null)) {
    throw new CallError(403, 'Calling is not available for this number')
  }
  if (!data?.waba_id) {
    throw new CallError(400, 'Add the WhatsApp Business Account ID in Settings → WhatsApp first')
  }
  return { wabaId: data.waba_id as string, accessToken: decrypt(data.access_token) }
}

async function status(wabaId: string, accessToken: string) {
  const template = await getPermissionTemplate(wabaId, accessToken)
  return NextResponse.json({
    status: template?.status ?? null,
    body: PERMISSION_TEMPLATE.body,
  })
}

/** GET /api/whatsapp/calling/template (admin+) → { status: string | null, body } */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')
    const { wabaId, accessToken } = await loadWaba(accountId)
    return await status(wabaId, accessToken).catch((err) => {
      throw new CallError(502, callingErrorMessage(err))
    })
  } catch (err) {
    return toCallErrorResponse(err)
  }
}

/** POST (admin+) — submit the call-permission template to Meta for review. */
export async function POST() {
  try {
    const { accountId } = await requireRole('admin')
    const { wabaId, accessToken } = await loadWaba(accountId)
    try {
      if (!(await getPermissionTemplate(wabaId, accessToken))) {
        await createPermissionTemplate(wabaId, accessToken)
      }
      return await status(wabaId, accessToken)
    } catch (err) {
      throw new CallError(502, callingErrorMessage(err))
    }
  } catch (err) {
    return toCallErrorResponse(err)
  }
}
