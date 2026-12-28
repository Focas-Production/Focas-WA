import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  isCallingAvailable,
  isCallingOn,
  saveCoexistenceFlag,
  type CallingFlags,
} from '@/lib/calls/eligibility'
import { callingErrorMessage, setCallingEnabled } from '@/lib/whatsapp/calling-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { verifyPhoneNumber } from '@/lib/whatsapp/meta-api'

interface Config extends CallingFlags {
  phone_number_id: string
  access_token: string
}

async function loadConfig(accountId: string): Promise<Config | null> {
  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('phone_number_id, access_token, is_coexistence, calling_enabled')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    // 42703 = column missing: migration 059 isn't applied, so no calling.
    // Anything else is a hiccup, not a "no": the UI must keep its state,
    // because hiding calling would drop a call in progress.
    if (error.code !== '42703') throw new Error(`config read failed: ${error.message}`)
    console.warn('[calling] apply migration 059_whatsapp_calls.sql to enable calling')
    return null
  }
  return data as Config | null
}

/** Ask Meta whether the number is coexistence, and remember the answer. */
async function refreshFlags(accountId: string, config: Config): Promise<CallingFlags> {
  const info = await verifyPhoneNumber({
    phoneNumberId: config.phone_number_id,
    accessToken: decrypt(config.access_token),
  })
  const coexistence = info.is_on_biz_app === true
  if (coexistence !== config.is_coexistence) {
    await saveCoexistenceFlag(supabaseAdmin(), {
      accountId,
      coexistence,
      numberChanged: false,
    })
  }
  return {
    is_coexistence: coexistence,
    calling_enabled: config.calling_enabled && !coexistence,
  }
}

/**
 * GET /api/whatsapp/calling[?refresh=1] → { available, enabled }
 *
 * `available` is false for coexistence numbers and the UI then hides
 * everything about calling. Uses the stored flag; asks Meta when it was
 * never checked or with ?refresh=1.
 */
export async function GET(request: Request) {
  try {
    const { accountId } = await getCurrentAccount()
    const config = await loadConfig(accountId)
    if (!config) return NextResponse.json({ available: false, enabled: false })

    let flags: CallingFlags = config
    const refresh = new URL(request.url).searchParams.get('refresh') === '1'
    if (refresh || config.is_coexistence == null) {
      try {
        flags = await refreshFlags(accountId, config)
      } catch (err) {
        console.warn('[calling] Meta check failed, using stored flag:', err)
      }
    }
    return NextResponse.json({
      available: isCallingAvailable(flags),
      enabled: isCallingOn(flags),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PATCH /api/whatsapp/calling  (admin+)  Body: { enabled: boolean } */
export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await request.json().catch(() => null)
    if (typeof body?.enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled must be a boolean' }, { status: 400 })
    }
    const enabled: boolean = body.enabled

    const config = await loadConfig(accountId)
    if (!config) {
      return NextResponse.json({ error: 'WhatsApp is not connected.' }, { status: 400 })
    }

    try {
      const flags = await refreshFlags(accountId, config)
      if (!isCallingAvailable(flags)) {
        return NextResponse.json(
          { error: 'Calling is not available for coexistence numbers.' },
          { status: 403 },
        )
      }
      await setCallingEnabled({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
        enabled,
      })
    } catch (err) {
      return NextResponse.json({ error: callingErrorMessage(err) }, { status: 502 })
    }

    const { error } = await supabaseAdmin()
      .from('whatsapp_config')
      .update({ calling_enabled: enabled })
      .eq('account_id', accountId)
    if (error) throw new Error(`calling_enabled update failed: ${error.message}`)

    return NextResponse.json({ available: true, enabled })
  } catch (err) {
    return toErrorResponse(err)
  }
}
