import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { createDocument, DOCUMENT_COLUMNS } from '@/lib/ai/documents'
import { checkLength, cleanText, SourceError, TITLE_MAX } from '@/lib/ai/sources/text'

/**
 * GET /api/ai/knowledge[?agent_id=]
 *
 * List one agent's own documents, or without `agent_id` the shared ones
 * (any member).
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const agentId = new URL(request.url).searchParams.get('agent_id')
    const all = supabase
      .from('ai_knowledge_documents')
      .select(DOCUMENT_COLUMNS)
      .eq('account_id', accountId)
    const { data, error } = await (agentId
      ? all.eq('agent_id', agentId)
      : all.is('agent_id', null)
    ).order('updated_at', { ascending: false })
    if (error) {
      console.error('[ai/knowledge GET] error:', error)
      return NextResponse.json(
        { error: 'Failed to load knowledge base' },
        { status: 500 },
      )
    }
    return NextResponse.json({ documents: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/knowledge  (admin+)
 *
 * Create a typed document, then chunk + (optionally) embed it. If indexing
 * fails the document is still saved so the admin can retry via reindex.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    const content = typeof body?.content === 'string' ? cleanText(body.content) : ''
    if (!title || !content) {
      return NextResponse.json(
        { error: 'title and content are required' },
        { status: 400 },
      )
    }
    checkLength(content)
    const saved = await createDocument(
      supabase,
      {
        accountId,
        userId,
        agentId: typeof body.agent_id === 'string' && body.agent_id ? body.agent_id : null,
      },
      { title: title.slice(0, TITLE_MAX), content, source: 'text' },
    )
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
    return NextResponse.json({ success: true, id: saved.id, warning: saved.warning })
  } catch (err) {
    if (err instanceof SourceError) {
      return NextResponse.json({ error: err.message }, { status: 422 })
    }
    return toErrorResponse(err)
  }
}
