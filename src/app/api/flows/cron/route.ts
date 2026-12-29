import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { wakeDueRuns } from '@/lib/flows/engine'
import { resolveFallbackPolicy } from '@/lib/flows/fallback'
import { engineSendText } from '@/lib/flows/meta-send'

const PAGE = 500

/**
 * Continue chatbots whose Time Delay is over, then sweep abandoned runs.
 *
 * Reads each active run's parent-flow `fallback_policy.on_timeout_hours`
 * to compute the staleness cutoff (default 24h), then marks any run
 * past its cutoff as `timed_out`. Writes a matching `flow_run_events`
 * row for the audit trail.
 *
 * Without this sweep, a customer who abandons a flow mid-conversation
 * keeps a row in `idx_one_active_run_per_contact` (the partial unique
 * index on `flow_runs WHERE status='active'`) forever — blocking any
 * new triggers for them. The cron is therefore not optional.
 *
 * Auth: re-uses `AUTOMATION_CRON_SECRET` so operators only have one
 * secret to provision. The two endpoints (`/api/automations/cron`
 * and this one) are independent operations; we keep them on separate
 * URLs so one failing doesn't block the other.
 *
 * Hosting: hit on a schedule (Vercel Cron / GitHub Actions / external
 * pinger). Timeouts can be set in minutes, so every 5 minutes or less.
 * Time Delays are also handled by `/api/automations/cron`.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  // Constant-time compare so an attacker who can hit the endpoint
  // can't recover the secret byte-by-byte from response-time deltas.
  // Length pre-check is required by timingSafeEqual (throws otherwise)
  // and leaks only the length itself, which isn't sensitive.
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = supabaseAdmin()
  const now = new Date()

  const woken = await wakeDueRuns()

  type Row = {
    id: string
    account_id: string
    user_id: string
    contact_id: string | null
    conversation_id: string | null
    last_advanced_at: string
    flows: { fallback_policy: unknown } | { fallback_policy: unknown }[] | null
  }

  let swept = 0
  let lastId = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    // Runs waiting on a Time Delay are not abandoned. Paged by id, so a
    // large backlog can't hide runs past the API's row limit.
    const { data: runs, error } = await admin
      .from('flow_runs')
      .select(
        'id, account_id, user_id, contact_id, conversation_id, last_advanced_at, flows ( fallback_policy )',
      )
      .eq('status', 'active')
      .is('wake_at', null)
      .gt('id', lastId)
      .order('id', { ascending: true })
      .limit(PAGE)
    if (error) {
      console.error('[flows-cron] active-run scan failed:', error.message)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    for (const r of (runs ?? []) as Row[]) {
      const flowsField = Array.isArray(r.flows) ? r.flows[0] : r.flows
      const policy = resolveFallbackPolicy(flowsField?.fallback_policy ?? null)
      const ageHours =
        (now.getTime() - new Date(r.last_advanced_at).getTime()) / 3_600_000
      if (ageHours < policy.on_timeout_hours) continue

      // Guarded by status and last_advanced_at: a reply that arrived while
      // we were scanning keeps its run.
      const { data: updated } = await admin
        .from('flow_runs')
        .update({
          status: 'timed_out',
          ended_at: now.toISOString(),
          end_reason: 'stale_sweep',
        })
        .eq('id', r.id)
        .eq('status', 'active')
        .eq('last_advanced_at', r.last_advanced_at)
        .select('id')
      if (!updated?.length) continue

      swept += 1
      let sendError = ''
      // Past 24 hours WhatsApp refuses anything but a template.
      if (policy.timeout_message && ageHours < 24 && r.contact_id && r.conversation_id) {
        await engineSendText({
          accountId: r.account_id,
          userId: r.user_id,
          contactId: r.contact_id,
          conversationId: r.conversation_id,
          text: policy.timeout_message,
        }).catch((err) => {
          sendError = err instanceof Error ? err.message : String(err)
        })
      }
      await admin.from('flow_run_events').insert({
        flow_run_id: r.id,
        event_type: 'timeout',
        payload: {
          age_hours: Math.round(ageHours * 10) / 10,
          policy_hours: policy.on_timeout_hours,
          ...(sendError ? { reason: sendError } : {}),
        },
      })
    }
    if (!runs || runs.length < PAGE) break
    lastId = (runs[runs.length - 1] as Row).id
  }

  return NextResponse.json({ swept, woken })
}
