// ============================================================
// GET /api/comment-automations/[id]/events — activity log
//
// Newest first; `?page=` (from 0) and `?limit=`. Optional `?status=` filter.
// Any member.
// ============================================================

import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { PAST_END, pageParams } from '@/lib/pagination'

const STATUSES = new Set(['processing', 'retry', 'completed', 'partial', 'failed', 'skipped'])

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await getCurrentAccount()
    const url = new URL(request.url)
    const status = url.searchParams.get('status')
    const { range } = pageParams(url.searchParams)

    let query = ctx.supabase
      .from('comment_automation_events')
      .select('*', { count: 'exact' })
      .eq('account_id', ctx.accountId)
      .eq('automation_id', id)
      .order('created_at', { ascending: false })
      .order('id')
      .range(...range)
    if (status && STATUSES.has(status)) query = query.eq('status', status)

    const { data, count, error } = await query
    if (error && error.code !== PAST_END) {
      console.error('[GET comment automation events]', error)
      return NextResponse.json({ error: 'Failed to load activity' }, { status: 500 })
    }
    return NextResponse.json({ events: data ?? [], total: count ?? 0 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
