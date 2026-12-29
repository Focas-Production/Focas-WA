import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { rulesUsing } from '@/lib/automations/usage'
import { parseSequence } from '@/lib/sequences/validate'

type Params = { params: Promise<{ id: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => NextResponse.json({ error: 'Sequence not found' }, { status: 404 })

/** GET — the sequence, its messages, their numbers and the rules starting it. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const [sequence, steps, stats, rules] = await Promise.all([
      supabase
        .from('sequences')
        .select('id, name, is_active, stop_on_reply, send_from, send_to, timezone')
        .eq('id', id)
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase
        .from('sequence_steps')
        .select('id, delay_minutes, step_type, step_config')
        .eq('sequence_id', id)
        .order('position'),
      supabase.rpc('sequence_step_stats', { p_sequence_id: id }),
      rulesUsing(supabase, accountId, 'sequence_id', id),
    ])
    const error = sequence.error ?? steps.error ?? stats.error
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!sequence.data) return notFound()
    return NextResponse.json({
      sequence: { ...sequence.data, steps: steps.data },
      stats: stats.data,
      started_by: rules,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT — save the whole sequence (agent+). */
export async function PUT(request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('agent')
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const parsed = parseSequence(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { steps, ...fields } = parsed.value

    const db = supabaseAdmin()
    const { data: owned } = await db
      .from('sequences')
      .select('id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!owned) return notFound()

    // Messages first: if this fails, it isn't switched on without them.
    const { error: stepsError } = await db.rpc('replace_sequence_steps', {
      p_sequence_id: id,
      p_steps: steps,
    })
    if (stepsError) return NextResponse.json({ error: stepsError.message }, { status: 500 })
    const { error } = await db
      .from('sequences')
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    const { data: saved, error: readError } = await db
      .from('sequence_steps')
      .select('id, delay_minutes, step_type, step_config')
      .eq('sequence_id', id)
      .order('position')
    if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
    return NextResponse.json({ steps: saved })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE — with its history (agent+). Refused while a rule uses it. */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('agent')
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const db = supabaseAdmin()
    const rules = await rulesUsing(db, accountId, 'sequence_id', id)
    if (rules.length) {
      return NextResponse.json(
        { error: `Still used by ${rules.map((n) => `"${n}"`).join(', ')}. Change that first.` },
        { status: 409 },
      )
    }
    const { data, error } = await db
      .from('sequences')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data?.length) return notFound()
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
