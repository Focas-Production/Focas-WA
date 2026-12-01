// ============================================================
// GET /api/comment-automations/posts?channel_id=…&after=…
//
// Recent posts / reels of a connected Instagram account or Facebook
// Page, for the builder's post picker. Agent+ (it spends the Page
// token on Graph calls); per-user rate limited.
// ============================================================

import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listSocialPosts, type SocialChannelKind } from '@/lib/social/graph-api'

export async function GET(request: Request) {
  try {
    const ctx = await requireRole('agent')
    const limit = checkRateLimit(`commentAutomationPosts:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const url = new URL(request.url)
    const channelId = url.searchParams.get('channel_id')
    const after = url.searchParams.get('after')
    if (!channelId) return NextResponse.json({ error: 'channel_id is required' }, { status: 400 })

    // Token column is read with the service role, scoped to the account.
    const { data: row } = await supabaseAdmin()
      .from('social_channels')
      .select('channel, external_id, page_access_token, status')
      .eq('id', channelId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (!row) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    if (row.status !== 'connected') {
      return NextResponse.json({ error: 'This channel is disconnected. Reconnect it in Settings.' }, { status: 409 })
    }

    try {
      const result = await listSocialPosts({
        channel: row.channel as SocialChannelKind,
        externalId: row.external_id,
        pageAccessToken: decrypt(row.page_access_token),
        after,
      })
      return NextResponse.json({ posts: result.posts, next_cursor: result.nextCursor })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown Meta API error'
      return NextResponse.json({ error: `Meta API error: ${message}` }, { status: 502 })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
