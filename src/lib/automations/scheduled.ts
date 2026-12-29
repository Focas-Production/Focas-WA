import type { Automation, TimeBasedTriggerConfig } from '@/types'
import { selectAll } from '@/lib/supabase/select-all'
import { supabaseAdmin } from './admin-client'
import { nextRun } from './schedule'

// ------------------------------------------------------------
// `time_based` rules.
//
// A due rule is not executed inline: it is fanned out to one
// `automation_pending_executions` row per contact, and the queue the
// cron already drains for `wait` steps does the sending. A large
// audience therefore survives a restart half way through.
// ------------------------------------------------------------

const INSERT_CHUNK = 500

/** Value for automations.next_run_at whenever a rule is saved. */
export function computeNextRunAt(
  rule: { trigger_type: string; trigger_config: unknown; is_active: boolean },
  after: Date = new Date(),
): string | null {
  if (!rule.is_active || rule.trigger_type !== 'time_based') return null
  const cfg = (rule.trigger_config ?? {}) as Partial<TimeBasedTriggerConfig>
  if (!cfg.schedule || !cfg.timezone) return null
  return nextRun(cfg.schedule, cfg.timezone, after)?.toISOString() ?? null
}

/** Queue every due scheduled rule. Never throws. */
export async function enqueueDueSchedules(
  now: Date = new Date(),
): Promise<{ rules: number; contacts: number }> {
  const db = supabaseAdmin()
  const result = { rules: 0, contacts: 0 }

  const { data: due, error } = await db
    .from('automations')
    .select('*')
    .eq('trigger_type', 'time_based')
    .eq('is_active', true)
    .lte('next_run_at', now.toISOString())
    .order('next_run_at', { ascending: true })
    .limit(20)
  if (error) {
    console.error('[automations] schedule scan failed:', error.message)
    return result
  }

  for (const rule of (due ?? []) as Automation[]) {
    try {
      // Move the due time first, conditional on the value we read: only
      // one of two overlapping crons wins. Counting from `now` means that
      // after an outage a rule runs once, not once per missed slot.
      const { data: claimed, error: claimErr } = await db
        .from('automations')
        .update({ next_run_at: computeNextRunAt(rule, now) })
        .eq('id', rule.id)
        .eq('next_run_at', rule.next_run_at as string)
        .select('id')
      if (claimErr) throw new Error(claimErr.message)
      if (!claimed || claimed.length === 0) continue

      const count = await enqueueAudience(rule, now)
      result.rules += 1
      result.contacts += count
    } catch (err) {
      console.error('[automations] schedule failed:', rule.id, err)
    }
  }
  return result
}

async function enqueueAudience(rule: Automation, now: Date): Promise<number> {
  const db = supabaseAdmin()
  const tagId = (rule.trigger_config as Partial<TimeBasedTriggerConfig>).audience_tag_id
  if (!tagId) return 0

  // contact_tags has no account_id; the inner join keeps this tenant-safe.
  const members = await selectAll<{ contact_id: string }>((from, to) =>
    db
      .from('contact_tags')
      .select('contact_id, contacts!inner(account_id)')
      .eq('tag_id', tagId)
      .eq('contacts.account_id', rule.account_id)
      .order('contact_id')
      .range(from, to),
  )

  for (let i = 0; i < members.length; i += INSERT_CHUNK) {
    const rows = members
      .slice(i, i + INSERT_CHUNK)
      .map((m) => ({ contact_id: m.contact_id, log_id: crypto.randomUUID() }))
    const shared = {
      automation_id: rule.id,
      account_id: rule.account_id,
      user_id: rule.user_id,
    }
    const { error: logErr } = await db.from('automation_logs').insert(
      rows.map((r) => ({
        ...shared,
        id: r.log_id,
        contact_id: r.contact_id,
        trigger_event: 'time_based',
        steps_executed: [],
        status: 'partial',
      })),
    )
    if (logErr) throw new Error(logErr.message)
    const { error: queueErr } = await db.from('automation_pending_executions').insert(
      rows.map((r) => ({
        ...shared,
        contact_id: r.contact_id,
        log_id: r.log_id,
        parent_step_id: null,
        branch: null,
        next_step_position: 0,
        context: {},
        run_at: now.toISOString(),
        status: 'pending',
      })),
    )
    if (queueErr) throw new Error(queueErr.message)
  }

  const { error } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: rule.id,
  })
  if (error) console.error('[automations] increment counter failed:', error)
  return members.length
}
