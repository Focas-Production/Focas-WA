import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { SEQUENCE_NAME_MAX } from '@/lib/sequences/validate'

/** GET — every sequence with its numbers (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const [list, stats] = await Promise.all([
      supabase
        .from('sequences')
        .select('id, name, is_active, updated_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false }),
      supabase.rpc('sequence_stats'),
    ])
    const error = list.error ?? stats.error
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const numbers = new Map(
      (stats.data as { sequence_id: string }[]).map(({ sequence_id, ...n }) => [sequence_id, n]),
    )
    return NextResponse.json({
      sequences: (list.data ?? []).map((s) => ({ ...s, ...numbers.get(s.id) })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST { name } — a new, switched-off sequence (agent+). */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > SEQUENCE_NAME_MAX) {
      return NextResponse.json(
        { error: `Give the sequence a name of up to ${SEQUENCE_NAME_MAX} characters.` },
        { status: 400 },
      )
    }
    const { data, error } = await supabaseAdmin()
      .from('sequences')
      .insert({ account_id: accountId, user_id: userId, name })
      .select('id')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ id: data.id }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
