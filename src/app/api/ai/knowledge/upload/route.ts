import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { createDocument } from '@/lib/ai/documents'
import { fileToText, MAX_FILE_BYTES } from '@/lib/ai/sources/file'
import { SourceError, TITLE_MAX } from '@/lib/ai/sources/text'

export const maxDuration = 60

/** POST multipart { file, agent_id? } — keep a file's text (admin+). */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const tooLarge = () =>
      NextResponse.json(
        { error: `The file must be ${MAX_FILE_BYTES / 1024 / 1024} MB or smaller.` },
        { status: 413 },
      )
    // Before reading: a body over 10 MB arrives cut short.
    if (Number(request.headers.get('content-length')) > MAX_FILE_BYTES + 64 * 1024) {
      return tooLarge()
    }
    const form = await request.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Choose a file.' }, { status: 400 })
    }
    if (file.size > MAX_FILE_BYTES) return tooLarge()
    const agentId = form?.get('agent_id')

    const content = await fileToText(file.name, new Uint8Array(await file.arrayBuffer()))
    const saved = await createDocument(
      supabase,
      { accountId, userId, agentId: typeof agentId === 'string' && agentId ? agentId : null },
      { title: file.name.slice(0, TITLE_MAX), content, source: 'file' },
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
