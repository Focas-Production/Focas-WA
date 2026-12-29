import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { parseTeam, syncTeamMembers, type Team } from '@/lib/teams'

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('teams')
      .select('id, name, team_members(user_id)')
      .eq('account_id', accountId)
      .order('name')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const teams: Team[] = (data ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      member_ids: (t.team_members as { user_id: string }[]).map((m) => m.user_id),
    }))
    return NextResponse.json({ teams })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const parsed = parseTeam(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('teams')
      .insert({ account_id: accountId, name: parsed.value.name })
      .select('id')
      .single()
    if (error) {
      return isUniqueViolation(error)
        ? NextResponse.json({ error: 'A team with this name already exists.' }, { status: 409 })
        : NextResponse.json({ error: error.message }, { status: 500 })
    }
    const memberError = await syncTeamMembers(db, accountId, data.id, parsed.value.member_ids)
    if (memberError) {
      await db.from('teams').delete().eq('id', data.id).eq('account_id', accountId)
      return NextResponse.json({ error: memberError }, { status: 400 })
    }
    return NextResponse.json({ team: { id: data.id, ...parsed.value } }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
