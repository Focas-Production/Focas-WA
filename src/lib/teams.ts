import type { SupabaseClient } from '@supabase/supabase-js'

export interface Team {
  id: string
  name: string
  member_ids: string[]
}

export type TeamInput = { name: string; member_ids: string[] }

export function parseTeam(
  body: unknown,
): { ok: true; value: TeamInput } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name) return { ok: false, error: 'Give the team a name.' }
  if (name.length > 80) return { ok: false, error: 'Name must be 80 characters or fewer.' }
  if (!Array.isArray(b.member_ids) || b.member_ids.some((m) => typeof m !== 'string')) {
    return { ok: false, error: 'member_ids must be a list.' }
  }
  return { ok: true, value: { name, member_ids: [...new Set(b.member_ids as string[])] } }
}

/**
 * Make the team's members exactly `memberIds`. Only touches the
 * difference, so members who stay keep their place in the rotation.
 */
export async function syncTeamMembers(
  db: SupabaseClient,
  accountId: string,
  teamId: string,
  memberIds: string[],
): Promise<string | null> {
  if (memberIds.length > 0) {
    // Service-role write: never accept a user from another account.
    const { data, error } = await db
      .from('profiles')
      .select('user_id')
      .eq('account_id', accountId)
      .in('user_id', memberIds)
    if (error) return error.message
    if ((data ?? []).length !== memberIds.length) return 'Some members are not in this account.'
  }

  const { data: current, error } = await db
    .from('team_members')
    .select('user_id')
    .eq('team_id', teamId)
  if (error) return error.message
  const had = new Set((current ?? []).map((m) => m.user_id as string))
  const want = new Set(memberIds)
  const removed = [...had].filter((id) => !want.has(id))
  const added = memberIds.filter((id) => !had.has(id))

  if (removed.length > 0) {
    const { error: delErr } = await db
      .from('team_members')
      .delete()
      .eq('team_id', teamId)
      .in('user_id', removed)
    if (delErr) return delErr.message
  }
  if (added.length > 0) {
    const { error: addErr } = await db
      .from('team_members')
      .insert(added.map((user_id) => ({ team_id: teamId, user_id })))
    if (addErr) return addErr.message
  }
  return null
}
