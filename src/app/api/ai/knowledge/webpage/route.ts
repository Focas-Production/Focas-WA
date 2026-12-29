import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { createDocument } from '@/lib/ai/documents'
import { SourceError } from '@/lib/ai/sources/text'
import { normalizeUrl, webpageToText } from '@/lib/ai/sources/webpage'

export const maxDuration = 60

/** POST { url, agent_id? } — keep a webpage's text (admin+). */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const url = normalizeUrl(typeof body?.url === 'string' ? body.url : '')
    const agentId = typeof body?.agent_id === 'string' && body.agent_id ? body.agent_id : null

    const same = supabase
      .from('ai_knowledge_documents')
      .select('id')
      .eq('account_id', accountId)
      .eq('source_url', url)
    const { data: existing } = await (agentId
      ? same.eq('agent_id', agentId)
      : same.is('agent_id', null)
    ).limit(1)
    if (existing?.length) {
      return NextResponse.json(
        { error: 'This page is already in the list. Refresh it there to get its latest text.' },
        { status: 409 },
      )
    }

    const page = await webpageToText(url)
    const saved = await createDocument(
      supabase,
      { accountId, userId, agentId },
      { title: page.title, content: page.text, source: 'webpage', sourceUrl: page.url },
    )
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
    return NextResponse.json({ id: saved.id, warning: saved.warning }, { status: 201 })
  } catch (err) {
    if (err instanceof SourceError) {
      return NextResponse.json({ error: err.message }, { status: 422 })
    }
    return toErrorResponse(err)
  }
}
