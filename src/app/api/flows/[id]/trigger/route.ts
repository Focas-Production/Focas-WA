import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { TriggerError, triggerChatbot } from '@/lib/flows/trigger'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// A chatbot can send several messages before it waits for an answer.
export const maxDuration = 60

/** POST /api/flows/[id]/trigger — start a chatbot in a chat, from the Inbox. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const { runId } = await triggerChatbot({
      accountId,
      flowId: id,
      conversationId: typeof body?.conversation_id === 'string' ? body.conversation_id : '',
      replaceRunning: body?.replace_running === true,
      startedBy: { source: 'inbox', id: userId },
    })
    return NextResponse.json({ run_id: runId }, { status: 201 })
  } catch (err) {
    if (err instanceof TriggerError) {
      return NextResponse.json({ error: err.message, code: err.code, running: err.running }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
