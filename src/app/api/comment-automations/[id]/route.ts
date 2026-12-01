// ============================================================
// /api/comment-automations/[id]
//
//   GET    — one rule (any member).
//   PATCH  — partial update (agent+). The merged result is validated
//            for activation whenever it would be active, so flipping
//            the list-page switch can't activate a broken rule.
//   DELETE — remove the rule and its activity log (agent+).
// ============================================================

import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  activationIssues,
  normalizeCommentAutomationInput,
} from '@/lib/comment-automations/validate'
import { filterAccountTags, loadAccountChannel } from '@/lib/comment-automations/server'
import type { CommentAutomation } from '@/lib/comment-automations/types'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Params) {
  try {
    const { id } = await params
    const ctx = await getCurrentAccount()
    const { data, error } = await ctx.supabase
      .from('comment_automations')
      .select('*')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: 'Failed to load' }, { status: 500 })
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ automation: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const { id } = await params
    const ctx = await requireRole('agent')
    const limit = checkRateLimit(`commentAutomations:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: existing } = await ctx.supabase
      .from('comment_automations')
      .select('*')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => null)
    const { data: patch, errors } = normalizeCommentAutomationInput(body)
    if (errors.length) return NextResponse.json({ error: errors[0], issues: errors }, { status: 400 })

    const update: Record<string, unknown> = { ...patch }
    const merged = { ...(existing as CommentAutomation), ...patch }

    // Channel: validate on change; a NULL (disconnected) channel can't run.
    let channelKind = merged.social_channel_id ? (existing as CommentAutomation).channel : null
    if (patch.social_channel_id && patch.social_channel_id !== existing.social_channel_id) {
      const channel = await loadAccountChannel(ctx.supabase, ctx.accountId, patch.social_channel_id)
      if (!channel) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
      update.channel = channel.channel
      update.channel_external_id = channel.external_id
      channelKind = channel.channel
    }
    if (patch.tag_ids) {
      update.tag_ids = await filterAccountTags(ctx.supabase, ctx.accountId, patch.tag_ids)
    }

    if (merged.is_active) {
      const issues = activationIssues(merged, channelKind)
      if (issues.length) return NextResponse.json({ error: issues[0], issues }, { status: 400 })
    }

    const { data: saved, error } = await ctx.supabase
      .from('comment_automations')
      .update(update)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('*')
      .single()
    if (error) {
      console.error('[PATCH /api/comment-automations] update failed:', error)
      return NextResponse.json({ error: 'Failed to save comment automation' }, { status: 500 })
    }
    return NextResponse.json({ automation: saved })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { id } = await params
    const ctx = await requireRole('agent')
    const { data, error } = await ctx.supabase
      .from('comment_automations')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
    if (error) {
      console.error('[DELETE /api/comment-automations] delete failed:', error)
      return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
    }
    if (!data?.length) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
