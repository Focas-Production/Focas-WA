import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { sendHighPriorityAlert } from '@/lib/triage/alert'

/**
 * POST /api/tickets/test-alert  (admin+)
 *
 * Sends the saved HIGH-priority alert template to the saved alert
 * number with sample values, so the admin can confirm the template and
 * number work. Charged to the wallet like any template send.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ticket-test-alert:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: settings } = await supabase
      .from('triage_settings')
      .select('alert_phone, alert_template_name, alert_template_language')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!settings?.alert_phone || !settings.alert_template_name) {
      return NextResponse.json(
        { error: 'Save an alert number and template first.' },
        { status: 400 },
      )
    }

    try {
      const messageId = await sendHighPriorityAlert(
        supabaseAdmin(),
        accountId,
        {
          alertPhone: settings.alert_phone,
          templateName: settings.alert_template_name,
          templateLanguage: settings.alert_template_language || 'en',
        },
        {
          studentName: 'Test Student',
          studentPhone: '+910000000000',
          category: 'payment',
          summary: 'Test alert: student asks to pay the 2nd installment today.',
          latestMessage: 'Can I pay 2nd due amount today?',
        },
      )
      return NextResponse.json({ ok: true, message_id: messageId })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return NextResponse.json({ error: msg }, { status: 502 })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
