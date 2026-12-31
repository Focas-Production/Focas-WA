import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resumePendingExecution } from '@/lib/automations/engine'
import type { AutomationContext } from '@/lib/automations/engine'
import { sendDueFollowUps } from '@/lib/automations/default-replies'
import { wakeDueRuns } from '@/lib/flows/engine'
import { enqueueDueSchedules } from '@/lib/automations/scheduled'
import { processDueSequenceSteps } from '@/lib/sequences/engine'
import { drainCommentAutomationRetries } from '@/lib/comment-automations/engine'
import { deliverDueWebhooks } from '@/lib/webhooks/deliver'

/** Stop claiming new rows after this long, so a big scheduled audience
 *  drains over several ticks instead of one request running for ages. */
const DRAIN_BUDGET_MS = 45_000

/**
 * Queue due `time_based` rules, then drain due `automation_pending_executions` rows. Meant to be hit
 * on a schedule (Vercel Cron / external pinger) — requires a shared
 * secret via the `x-cron-secret` header to match
 * `AUTOMATION_CRON_SECRET`.
 *
 * The claim step (status = 'running') serves as a simple lock so
 * overlapping invocations don't double-process rows. Best-effort
 * only; expensive SELECT ... FOR UPDATE is avoided in favor of a
 * two-step UPDATE-by-id.
 *
 * Also retries outbound webhooks (lib/webhooks/deliver), and
 * comment-automation replies/DMs that hit a transient
 * Meta error (throttling, 5xx) — see lib/comment-automations/engine.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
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
  // Runs alongside everything below: other systems answering slowly must not
  // hold up messages to customers, nor the other way round.
  const webhooks = deliverDueWebhooks(admin)
    .then(async (sent) => {
      const { error } = await admin.rpc('prune_webhook_deliveries', { p_limit: 2000 })
      if (error) console.error('[automations cron] webhook log prune failed:', error.message)
      const sends = await admin.rpc('prune_api_sends')
      if (sends.error) console.error('[automations cron] API send log prune failed:', sends.error.message)
      return sent
    })
    .catch((err) => {
      console.error('[automations cron] webhooks failed:', err)
      return 0
    })

  // Independent of the automation queue below; never let it block it.
  const comments = await drainCommentAutomationRetries().catch((err) => {
    console.error('[automations cron] comment retry drain failed:', err)
    return { processed: 0 }
  })

  const startedAt = Date.now()
  const followUps = await sendDueFollowUps()
  const schedules = await enqueueDueSchedules()
  // Chatbot delays need the same every-minute tick as rule waits.
  const chatbots = await wakeDueRuns().catch((err) => {
    console.error('[automations cron] chatbot delays failed:', err)
    return 0
  })

  const sequences = await processDueSequenceSteps().catch((err) => {
    console.error('[automations cron] sequences failed:', err)
    return 0
  })

  let processed = 0
  while (Date.now() - startedAt < DRAIN_BUDGET_MS) {
    const { data: due, error } = await admin
      .from('automation_pending_executions')
      .select('*')
      .eq('status', 'pending')
      .lte('run_at', new Date().toISOString())
      .order('run_at', { ascending: true })
      .limit(50)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!due || due.length === 0) break

    let claimed = 0
    for (const row of due) {
      if (Date.now() - startedAt >= DRAIN_BUDGET_MS) break
      const { data: claim } = await admin
        .from('automation_pending_executions')
        .update({ status: 'running' })
        .eq('id', row.id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle()
      if (!claim) continue
      claimed++

      await resumePendingExecution({
        id: row.id as string,
        automation_id: row.automation_id as string,
        // account_id is NOT NULL on automation_pending_executions
        // post-017; the engine uses it for tenant-scoped lookups.
        account_id: row.account_id as string,
        user_id: row.user_id as string,
        contact_id: (row.contact_id as string | null) ?? null,
        log_id: (row.log_id as string | null) ?? null,
        parent_step_id: (row.parent_step_id as string | null) ?? null,
        branch: (row.branch as 'yes' | 'no' | null) ?? null,
        next_step_position: row.next_step_position as number,
        context: (row.context as AutomationContext) ?? {},
      })
      processed++
    }
    // Another cron holds the whole batch; leave it to finish.
    if (claimed === 0) break
  }

  return NextResponse.json({
    processed,
    scheduled: schedules,
    follow_ups: followUps,
    chatbots_continued: chatbots,
    sequence_messages: sequences,
    comment_retries: comments.processed,
    webhooks: await webhooks,
  })
}
