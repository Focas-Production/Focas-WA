import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { formErrorResponse, readBasics } from '@/lib/forms/api'

/** GET — every WhatsApp Flow with its numbers (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const [list, stats] = await Promise.all([
      supabase
        .from('wa_forms')
        .select('id, name, category, status, meta_flow_id, screens, updated_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false }),
      supabase.rpc('wa_form_stats'),
    ])
    const error = list.error ?? stats.error
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const numbers = new Map(
      (stats.data as { form_id: string }[]).map(({ form_id, ...n }) => [form_id, n]),
    )
    return NextResponse.json({
      forms: (list.data ?? []).map(({ screens, ...f }) => ({
        ...f,
        editable_here: screens !== null,
        ...numbers.get(f.id),
      })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST { name, category } — a new draft (agent+). */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const basics = readBasics(await request.json().catch(() => null))
    const { data, error } = await supabaseAdmin()
      .from('wa_forms')
      .insert({ ...basics, account_id: accountId, user_id: userId, screens: [] })
      .select('id')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ id: data.id }, { status: 201 })
  } catch (err) {
    return formErrorResponse(err)
  }
}
