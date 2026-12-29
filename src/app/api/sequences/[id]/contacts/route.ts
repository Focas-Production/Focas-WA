import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { stopEnrollments } from '@/lib/sequences/engine'

type Params = { params: Promise<{ id: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PAGE_SIZE = 25
const STATUSES = ['active', 'completed', 'stopped']

/** GET ?status=&page= — who is or was in the sequence, newest first. */
export async function GET(request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: 'Sequence not found' }, { status: 404 })
    const query = new URL(request.url).searchParams
    const page = Math.min(Math.max(Math.trunc(Number(query.get('page'))) || 0, 0), 100_000)
    const status = query.get('status')
    let list = supabase
      .from('sequence_enrollments')
      .select(
        'id, status, end_reason, next_run_at, created_at, ended_at, contacts(id, name, phone), sequence_sends(status, detail)',
        { count: 'exact' },
      )
      .eq('account_id', accountId)
      .eq('sequence_id', id)
      .order('created_at', { ascending: false })
      .order('id')
      .order('created_at', { referencedTable: 'sequence_sends', ascending: false })
      .limit(1, { referencedTable: 'sequence_sends' })
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
    if (status && STATUSES.includes(status)) list = list.eq('status', status)
    const { data, count, error } = await list
    // PGRST103: a page past the end.
    if (error && error.code !== 'PGRST103') {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({
      contacts: (data ?? []).map(({ sequence_sends, contacts, ...row }) => ({
        ...row,
        contact: contacts,
        last: sequence_sends?.[0] ?? null,
      })),
      total: count ?? 0,
      page_size: PAGE_SIZE,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST { tag_id } — add everyone with a tag. { stop: [ids] } — take out. */
export async function POST(request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    const db = supabaseAdmin()
    const { data: sequence } = UUID.test(id)
      ? await db
          .from('sequences')
          .select('is_active')
          .eq('id', id)
          .eq('account_id', accountId)
          .maybeSingle()
      : { data: null }
    if (!sequence) return NextResponse.json({ error: 'Sequence not found' }, { status: 404 })

    if (Array.isArray(body?.stop)) {
      const ids = (body.stop as unknown[]).filter((v): v is string => typeof v === 'string' && UUID.test(v))
      if (ids.length === 0 || ids.length > 500) {
        return NextResponse.json({ error: 'Choose who to take out.' }, { status: 400 })
      }
      const stopped = await stopEnrollments({ accountId, ids, sequenceId: id, reason: 'manual' })
      return NextResponse.json({ stopped })
    }

    if (typeof body?.tag_id !== 'string' || !UUID.test(body.tag_id)) {
      return NextResponse.json({ error: 'Choose a tag.' }, { status: 400 })
    }
    if (!sequence.is_active) {
      return NextResponse.json({ error: 'Turn the sequence on first.' }, { status: 409 })
    }
    const { data: added, error } = await db.rpc('enroll_in_sequence', {
      p_sequence_id: id,
      p_contact_ids: [],
      p_tag_id: body.tag_id,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ added })
  } catch (err) {
    return toErrorResponse(err)
  }
}
