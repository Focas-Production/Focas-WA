import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { parseDefaultActions, REPLY_ACTIONS } from '@/lib/automations/default-actions'

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('default_action_settings')
      .select('timezone, working_hours, actions')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    // null = never saved; the page fills in its own starting values.
    return NextResponse.json({ settings: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const parsed = parseDefaultActions(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const db = supabaseAdmin()

    // Every referenced item must exist in this account.
    const channels = Object.values(parsed.value.actions)
    const materialIds = [
      ...new Set(channels.flatMap((c) => REPLY_ACTIONS.map((k) => c?.[k]?.material_id))),
    ].filter((id): id is string => !!id)
    const teamIds = [...new Set(channels.map((c) => c?.route_new?.team_id))].filter(
      (id): id is string => !!id,
    )
    for (const [table, ids, message] of [
      ['reply_materials', materialIds, 'A chosen reply no longer exists.'],
      ['teams', teamIds, 'The chosen team no longer exists.'],
    ] as const) {
      if (ids.length === 0) continue
      const { data, error } = await db
        .from(table)
        .select('id')
        .eq('account_id', accountId)
        .in('id', ids)
      if (error || (data ?? []).length !== ids.length) {
        return NextResponse.json({ error: message }, { status: 400 })
      }
    }

    const { error } = await db
      .from('default_action_settings')
      .upsert({ account_id: accountId, ...parsed.value }, { onConflict: 'account_id' })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ settings: parsed.value })
  } catch (err) {
    return toErrorResponse(err)
  }
}
