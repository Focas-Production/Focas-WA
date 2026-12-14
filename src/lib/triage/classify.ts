import { generateReply } from '@/lib/ai/generate'
import type { AiConfig, AiUsage, ChatMessage } from '@/lib/ai/types'

export type TicketPriority = 'high' | 'normal' | 'low'

export const PRIORITY_RANK: Record<TicketPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
}

export interface TriageResult {
  priority: TicketPriority
  category: string
  summary: string
  reason: string
}

const BASE_PROMPT = `You are the support triage assistant for an education academy that coaches students for professional exams (CA). Students message the academy's WhatsApp number. Staff cannot read everything at once, so you decide how urgently each conversation needs a human.

You NEVER reply to the student. You only classify.

Read the recent conversation (oldest first). Focus on the student's latest message(s), using earlier messages only as context.

Priority rules:
- "high": anything about money or that blocks the student. Examples: fee payment, installments or dues ("can I pay my 2nd installment today"), payment links, failed or deducted payments, refunds, invoices; cannot log in or access classes, LMS, recordings or test series; urgent requests for today (class cancellation or reschedule today, exam or admit-card problems, deadlines); complaints, anger, or threats to leave; anything that needs action from staff today.
- "normal": a real question or request that needs a human reply but is not urgent. Examples: doubts about a subject, class schedule questions, study material requests, general enquiries about courses, a request to call back later.
- "low": no action needed. Examples: greetings ("good morning", "hi"), thanks, "ok", emojis, acknowledgements, or messages that only reply to something staff already handled.

If unsure between two levels, pick the higher one.

Respond with ONLY a JSON object, no markdown, in this exact shape:
{"priority":"high|normal|low","category":"<one or two words, e.g. payment, access, class, doubt, course enquiry, complaint, greeting>","summary":"<one short sentence in English describing what the student needs>","reason":"<short reason for the priority>"}`

export function buildTriagePrompt(instructions?: string | null): string {
  const extra = instructions?.trim()
  return extra
    ? `${BASE_PROMPT}\n\nAdditional rules from the academy (these override the defaults above):\n${extra}`
    : BASE_PROMPT
}

/** Flatten the chat into a single transcript so the classifier sees one
 *  user turn (works the same on OpenAI and Anthropic). */
export function buildTranscript(messages: ChatMessage[]): string {
  const lines = messages.map(
    (m) => `${m.role === 'user' ? 'Student' : 'Staff'}: ${m.content}`,
  )
  return `Conversation:\n${lines.join('\n')}\n\nClassify the student's latest message(s). JSON only.`
}

function clip(s: unknown, max: number): string {
  return typeof s === 'string' ? s.trim().slice(0, max) : ''
}

/** Parse the model's JSON. Tolerates code fences / chatter around it.
 *  Falls back to `normal` (a human still sees it) when unparseable. */
export function parseTriage(raw: string): TriageResult {
  const match = raw.match(/\{[\s\S]*\}/)
  let obj: Record<string, unknown> | null = null
  if (match) {
    try {
      obj = JSON.parse(match[0]) as Record<string, unknown>
    } catch {
      obj = null
    }
  }
  const p = typeof obj?.priority === 'string' ? obj.priority.toLowerCase().trim() : ''
  const priority: TicketPriority =
    p === 'high' || p === 'low' || p === 'normal' ? p : 'normal'
  return {
    priority,
    category: clip(obj?.category, 60) || 'general',
    summary: clip(obj?.summary, 300),
    reason: obj ? clip(obj.reason, 300) : 'AI response could not be parsed',
  }
}

export async function classifyConversation(args: {
  config: AiConfig
  messages: ChatMessage[]
  instructions?: string | null
}): Promise<TriageResult & { usage: AiUsage | null }> {
  const { text, usage } = await generateReply({
    config: args.config,
    systemPrompt: buildTriagePrompt(args.instructions),
    messages: [{ role: 'user', content: buildTranscript(args.messages) }],
  })
  return { ...parseTriage(text), usage }
}
