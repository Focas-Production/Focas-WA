import { generateReply } from '@/lib/ai/generate'
import type { AiConfig, AiUsage, ChatMessage } from '@/lib/ai/types'

import { customRulesPromptText, rulesAsPromptText } from './rules'

export type TicketPriority = 'high' | 'normal' | 'low'
/** What the AI returns: a ticket priority, or 'none' (no intent → no ticket). */
export type TriagePriority = TicketPriority | 'none'

export const PRIORITY_RANK: Record<TriagePriority, number> = {
  none: -1,
  low: 0,
  normal: 1,
  high: 2,
}

export interface TriageResult {
  priority: TriagePriority
  category: string
  summary: string
  reason: string
}

const BASE_PROMPT = `You are the support triage assistant for an education academy that coaches students for professional exams (CA). Students message the academy's WhatsApp number. Staff cannot read everything at once, so you decide whether a message needs a support ticket and how urgent it is.

You NEVER reply to the student. You only classify.

Read the recent conversation (oldest first). Classify the student's LATEST message(s); use earlier messages only as context (e.g. "yes today" after staff asked about a payment is still about payment).

Priority levels:
${rulesAsPromptText()}

Only messages with a real intent (a question, request, problem or update) get "high", "normal" or "low". Pure greetings, thanks, "ok", emojis and acknowledgements are "none".
If unsure between two levels, pick the higher one.

SUMMARY RULES (strict):
- The summary describes ONLY what the student asked or said in their LATEST message(s). Do not summarise the earlier conversation.
- Use only facts the student actually wrote in that latest message. NEVER add amounts, fees, dates, course names, batch names or other details from earlier messages, staff messages or your own guesses.
- Do not assume things the student didn't say (e.g. don't call an installment "pending" or "overdue" unless the student said so).
- Example: latest message "Can I pay 2nd installment?" → summary "Student is asking whether they can pay the 2nd installment."

Respond with ONLY a JSON object, no markdown, in this exact shape:
{"priority":"high|normal|low|none","category":"<one or two words, e.g. payment, access, class, doubt, course enquiry, complaint, greeting>","summary":"<one short sentence in English describing only what the student's latest message asks — no added details>","reason":"<short reason for the priority>"}`

export function buildTriagePrompt(instructions?: string | null): string {
  const custom = customRulesPromptText(instructions)
  return custom ? `${BASE_PROMPT}\n\n${custom}` : BASE_PROMPT
}

/** Flatten the chat into a single transcript so the classifier sees one
 *  user turn (works the same on OpenAI and Anthropic). */
export function buildTranscript(messages: ChatMessage[]): string {
  // Only the message that just arrived is classified + summarised.
  // Everything before it — including older unanswered student messages,
  // which already got their own triage — is context only.
  const lastIsStudent = messages.length > 0 && messages[messages.length - 1].role === 'user'
  const split = lastIsStudent ? messages.length - 1 : messages.length
  const line = (m: ChatMessage) =>
    `${m.role === 'user' ? 'Student' : 'Staff'}: ${m.content}`
  const earlier = messages.slice(0, split).map(line)
  const latest = messages.slice(split).map(line)
  const parts: string[] = []
  if (earlier.length) {
    parts.push(`Earlier conversation (context only — do NOT copy details from here into the summary):\n${earlier.join('\n')}`)
  }
  parts.push(`LATEST student message(s) — summarise only these:\n${latest.length ? latest.join('\n') : '(none)'}`)
  return `${parts.join('\n\n')}\n\nClassify the student's latest message(s). JSON only.`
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
  const priority: TriagePriority =
    p === 'high' || p === 'low' || p === 'normal' || p === 'none' ? p : 'normal'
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
