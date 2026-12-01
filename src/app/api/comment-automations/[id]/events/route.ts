// ============================================================
// GET /api/comment-automations/[id]/events — activity log
//
// Newest first, keyset-paginated: pass the last row's `created_at` as
// `?before=` for the next page. Optional `?status=` filter. Any member.
// ============================================================

import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

const STATUSES = new Set(['processing', 'retry', 'completed', 'partial', 'failed', 'skipped'])
const PAGE_SIZE = 50

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await getCurrentAccount()
    const url = new URL(request.url)
    const status = url.searchParams.get('status')
    const before = url.searchParams.get('before')

    let query = ctx.supabase
      .from('comment_automation_events')
      .select('*')
      .eq('account_id', ctx.accountId)
      .eq('automation_id', id)
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE + 1)
    if (status && STATUSES.has(status)) query = query.eq('status', status)
    if (before && !Number.isNaN(Date.parse(before))) query = query.lt('created_at', before)

    const { data, error } = await query
    if (error) {
      console.error('[GET comment automation events]', error)
      return NextResponse.json({ error: 'Failed to load activity' }, { status: 500 })
    }
    const rows = data ?? []
    const hasMore = rows.length > PAGE_SIZE
    const events = rows.slice(0, PAGE_SIZE)
    return NextResponse.json({
      events,
      next_before: hasMore ? events[events.length - 1].created_at : null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
