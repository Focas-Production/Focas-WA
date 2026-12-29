import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { inUseMessage } from '@/lib/automations/usage'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { parseTeam, syncTeamMembers } from '@/lib/teams'

type Params = { params: Promise<{ id: string }> }

export async function PUT(request: Request, { params }: Params) {
  const { id } = await params
  try {
    const { accountId } = await requireRole('admin')
    const parsed = parseTeam(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('teams')
      .update({ name: parsed.value.name })
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
      .maybeSingle()
    if (error) {
      return isUniqueViolation(error)
        ? NextResponse.json({ error: 'A team with this name already exists.' }, { status: 409 })
        : NextResponse.json({ error: error.message }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const memberError = await syncTeamMembers(db, accountId, id, parsed.value.member_ids)
    if (memberError) return NextResponse.json({ error: memberError }, { status: 400 })
    return NextResponse.json({ team: { id, ...parsed.value } })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params
  try {
    const { accountId } = await requireRole('admin')
    const db = supabaseAdmin()
    const inUse = await inUseMessage(db, accountId, 'team_id', id)
    if (inUse) return NextResponse.json({ error: inUse }, { status: 409 })
    const { error } = await db.from('teams').delete().eq('id', id).eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
