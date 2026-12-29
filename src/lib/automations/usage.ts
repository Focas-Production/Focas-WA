import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Names of the rules whose steps point at a library item, so deleting it
 * can be refused with a useful message instead of breaking them silently.
 */
export async function rulesUsing(
  db: SupabaseClient,
  accountId: string,
  key: 'material_id' | 'team_id' | 'flow_id' | 'ai_agent_id' | 'sequence_id',
  id: string,
): Promise<string[]> {
  const { data, error } = await db
    .from('automation_steps')
    .select('automations!inner(name, account_id)')
    .eq('automations.account_id', accountId)
    .eq(`step_config->>${key}`, id)
    .limit(20)
  if (error) throw new Error(error.message)
  const names = (data ?? []).map(
    (row) => (row.automations as unknown as { name: string }).name,
  )
  return [...new Set(names)]
}

/** True when a default reply points at the item. */
export async function defaultActionsUse(
  db: SupabaseClient,
  accountId: string,
  key: 'material_id' | 'team_id',
  id: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('default_action_settings')
    .select('actions')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const channels = Object.values((data?.actions ?? {}) as Record<string, Record<string, unknown>>)
  return channels.some((actions) =>
    Object.values(actions ?? {}).some((a) => (a as Record<string, unknown> | null)?.[key] === id),
  )
}

/** 409 message, or null when nothing uses the item. */
export async function inUseMessage(
  db: SupabaseClient,
  accountId: string,
  key: 'material_id' | 'team_id',
  id: string,
): Promise<string | null> {
  const [rules, defaults] = await Promise.all([
    rulesUsing(db, accountId, key, id),
    defaultActionsUse(db, accountId, key, id),
  ])
  const places = rules.map((n) => `"${n}"`)
  if (defaults) places.push('Default Actions')
  return places.length ? `Still used by ${places.join(', ')}. Change that first.` : null
}

const STARTING_STEP = {
  flow_id: 'start_flow',
  ai_agent_id: 'ai_handover',
  form_id: 'send_form',
} as const

/** Names of the rules and chatbots that start this chatbot, AI agent or form. */
export async function startedBy(
  db: SupabaseClient,
  accountId: string,
  key: keyof typeof STARTING_STEP,
  id: string,
): Promise<string[]> {
  let nodes = db
    .from('flow_nodes')
    .select('flows!inner(id, name, account_id)')
    .eq('flows.account_id', accountId)
    .eq('node_type', STARTING_STEP[key])
    .eq(`config->>${key}`, id)
  if (key === 'flow_id') nodes = nodes.neq('flow_id', id)
  const [rules, { data, error }] = await Promise.all([
    // Rules can't send a form themselves.
    key === 'form_id' ? [] : rulesUsing(db, accountId, key, id),
    nodes.limit(20),
  ])
  if (error) throw new Error(error.message)
  const flows = (data ?? []).map((row) => (row.flows as unknown as { name: string }).name)
  return [...new Set([...rules, ...flows])]
}

/** 409 message, or null when nothing starts it. */
export async function startedByMessage(
  ...args: Parameters<typeof startedBy>
): Promise<string | null> {
  const places = (await startedBy(...args)).map((n) => `"${n}"`)
  return places.length ? `Still started by ${places.join(', ')}. Change that first.` : null
}
