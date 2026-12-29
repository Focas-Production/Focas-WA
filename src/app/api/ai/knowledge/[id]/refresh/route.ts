import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { indexDocument } from '@/lib/ai/documents'
import { SourceError } from '@/lib/ai/sources/text'
import { webpageToText } from '@/lib/ai/sources/webpage'

export const maxDuration = 60

/** POST — read a saved webpage again (admin+). A failure keeps the old text. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const { data: doc } = await supabase
      .from('ai_knowledge_documents')
      .select('source_url')
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (!doc?.source_url) {
      return NextResponse.json({ error: 'Webpage not found' }, { status: 404 })
    }
    const page = await webpageToText(doc.source_url)
    const { error } = await supabase
      .from('ai_knowledge_documents')
      .update({ title: page.title, content: page.text })
      .eq('account_id', accountId)
      .eq('id', id)
    if (error) {
      console.error('[ai/knowledge refresh]', error)
      return NextResponse.json({ error: 'Failed to save the page' }, { status: 500 })
    }
    const warning = await indexDocument(supabase, accountId, id, page.text)
    return NextResponse.json({ id, warning })
  } catch (err) {
    if (err instanceof SourceError) {
      return NextResponse.json({ error: err.message }, { status: 422 })
    }
    return toErrorResponse(err)
  }
}
