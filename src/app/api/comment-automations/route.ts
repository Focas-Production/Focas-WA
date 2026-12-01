// ============================================================
// /api/comment-automations
//
//   GET  — this account's rules + its connected Instagram / Facebook
//          channels (for the builder's account picker). Any member.
//   POST — create a rule (agent+). Drafts may be incomplete; an
//          active rule must pass `activationIssues`.
// ============================================================

import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  activationIssues,
  normalizeCommentAutomationInput,
} from '@/lib/comment-automations/validate'
import {
  CHANNEL_SUMMARY_COLUMNS,
  filterAccountTags,
  loadAccountChannel,
} from '@/lib/comment-automations/server'
import { emptyCommentAutomationInput } from '@/lib/comment-automations/types'

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const [rules, channels] = await Promise.all([
      ctx.supabase
        .from('comment_automations')
        .select('*')
        .eq('account_id', ctx.accountId)
        .order('created_at', { ascending: false }),
      ctx.supabase
        .from('social_channels')
        .select(CHANNEL_SUMMARY_COLUMNS)
        .eq('account_id', ctx.accountId)
        .order('created_at', { ascending: true }),
    ])
    if (rules.error || channels.error) {
      console.error('[GET /api/comment-automations]', rules.error ?? channels.error)
      return NextResponse.json({ error: 'Failed to load comment automations' }, { status: 500 })
    }
    return NextResponse.json({ automations: rules.data ?? [], channels: channels.data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('agent')
    const limit = checkRateLimit(`commentAutomations:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const { data, errors } = normalizeCommentAutomationInput(body)
    if (!data.name) errors.push('name is required')
    if (errors.length) return NextResponse.json({ error: errors[0], issues: errors }, { status: 400 })

    const rule = { ...emptyCommentAutomationInput(), ...data }
    if (!rule.social_channel_id) {
      return NextResponse.json({ error: 'Choose an Instagram account or Facebook Page.' }, { status: 400 })
    }
    const channel = await loadAccountChannel(ctx.supabase, ctx.accountId, rule.social_channel_id)
    if (!channel) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })

    rule.tag_ids = await filterAccountTags(ctx.supabase, ctx.accountId, rule.tag_ids)

    if (rule.is_active) {
      const issues = activationIssues(rule, channel.channel)
      if (issues.length) {
        return NextResponse.json({ error: issues[0], issues }, { status: 400 })
      }
    }

    const { data: created, error } = await ctx.supabase
      .from('comment_automations')
      .insert({
        ...rule,
        account_id: ctx.accountId,
        created_by: ctx.userId,
        channel: channel.channel,
        channel_external_id: channel.external_id,
      })
      .select('*')
      .single()
    if (error) {
      console.error('[POST /api/comment-automations] insert failed:', error)
      return NextResponse.json({ error: 'Failed to create comment automation' }, { status: 500 })
    }
    return NextResponse.json({ automation: created }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
