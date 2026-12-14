// Default priority rules — the single source for both the classifier
// prompt (classify.ts) and the "what counts as what" list shown in
// Triage settings. No imports: safe to use from client components.

export interface PriorityRule {
  /** Value the AI returns. 'none' = no ticket is created. */
  key: 'high' | 'normal' | 'low' | 'none'
  label: string
  meaning: string
  examples: string[]
}

export const PRIORITY_RULES: PriorityRule[] = [
  {
    key: 'high',
    label: 'High',
    meaning: 'Money, blocked access, or needs staff action today. Sends the WhatsApp alert.',
    examples: [
      'Fee payment, installments or dues ("Can I pay my 2nd installment today?")',
      'Payment link requests, failed or deducted payments, refunds, invoices',
      'Cannot log in or access classes, LMS, recordings or test series',
      'Class cancellation or reschedule for today, urgent leave',
      'Exam, admit card, registration or deadline problems',
      'Complaints, anger, or threats to leave the course',
    ],
  },
  {
    key: 'normal',
    label: 'Medium',
    meaning: 'A real question or request that needs a human reply, but not urgently.',
    examples: [
      'Subject doubts and study questions',
      'Class schedule or timetable questions',
      'Study material, notes or book requests',
      'Course, batch or admission enquiries',
      'Request for a call back later',
    ],
  },
  {
    key: 'low',
    label: 'Low',
    meaning: 'Has some intent, but no reply is really needed soon.',
    examples: [
      'Feedback or suggestions about classes',
      'Information updates ("I will join from next week", "sent the document")',
      'Confirming a plan staff already made ("okay I will attend at 3pm")',
    ],
  },
  {
    key: 'none',
    label: 'No ticket',
    meaning: 'No intent, nothing to do. Not added as a ticket.',
    examples: [
      'Greetings ("Hi", "Good morning mam")',
      'Thanks, "ok", "sure", emojis, stickers',
      'Replies that only acknowledge what staff already said',
    ],
  },
]

export function rulesAsPromptText(): string {
  return PRIORITY_RULES.map(
    (r) =>
      `- "${r.key}" (${r.label}): ${r.meaning} Examples: ${r.examples.join('; ')}.`,
  ).join('\n')
}

// ------------------------------------------------------------
// Academy custom rules (Triage settings → "Your priority rules").
//
// Stored in `triage_settings.instructions` as plain text so no schema
// change is needed: one rule per line as `<level>: <topic>`, anything
// else is a free-text note for the AI. Older free-text instructions
// therefore load unchanged as notes.
// ------------------------------------------------------------

export type RuleLevel = PriorityRule['key']

export interface CustomRule {
  level: RuleLevel
  text: string
}

export const MAX_CUSTOM_RULES = 40
export const MAX_RULE_LENGTH = 200

const LEVEL_ALIASES: Record<string, RuleLevel> = {
  high: 'high',
  medium: 'normal',
  normal: 'normal',
  low: 'low',
  none: 'none',
  'no ticket': 'none',
}

export function levelLabel(level: RuleLevel): string {
  return PRIORITY_RULES.find((r) => r.key === level)?.label ?? level
}

export function parseInstructions(raw: string | null | undefined): {
  rules: CustomRule[]
  notes: string
} {
  const rules: CustomRule[] = []
  const notes: string[] = []
  for (const line of (raw ?? '').split('\n')) {
    const m = line.match(/^\s*(high|medium|normal|low|none|no ticket)\s*:\s*(.+?)\s*$/i)
    if (m) {
      rules.push({ level: LEVEL_ALIASES[m[1].toLowerCase()], text: m[2] })
    } else {
      notes.push(line)
    }
  }
  return { rules, notes: notes.join('\n').trim() }
}

export function serializeInstructions(rules: CustomRule[], notes: string): string | null {
  const lines = rules
    .map((r) => ({ level: r.level, text: r.text.replace(/\s+/g, ' ').trim().slice(0, MAX_RULE_LENGTH) }))
    .filter((r) => r.text)
    .slice(0, MAX_CUSTOM_RULES)
    .map((r) => `${r.level === 'normal' ? 'medium' : r.level}: ${r.text}`)
  const n = notes.trim()
  const out = [...lines, ...(n ? [n] : [])].join('\n')
  return out || null
}

/** Prompt section for the academy's own rules (overrides defaults). */
export function customRulesPromptText(raw: string | null | undefined): string {
  const { rules, notes } = parseInstructions(raw)
  if (rules.length === 0 && !notes) return ''
  const parts: string[] = [
    "ACADEMY RULES — these come from the academy and OVERRIDE the default levels above. If a student's message matches one of these topics, you MUST use that level.",
  ]
  for (const level of ['high', 'normal', 'low', 'none'] as RuleLevel[]) {
    const topics = rules.filter((r) => r.level === level).map((r) => r.text)
    if (topics.length) {
      parts.push(`Use "${level}" (${levelLabel(level)}) for: ${topics.map((t) => `"${t}"`).join(', ')}.`)
    }
  }
  if (notes) parts.push(`Other notes from the academy:\n${notes}`)
  return parts.join('\n')
}

/** One-tap suggestions shown under the rule builder. */
export const SUGGESTED_RULES: CustomRule[] = [
  { level: 'high', text: 'ICAI exam form, registration or exam fee' },
  { level: 'high', text: 'Admit card or exam centre problem' },
  { level: 'high', text: 'Wants to discontinue or asks for a refund' },
  { level: 'high', text: 'Class link not received or class not started' },
  { level: 'normal', text: 'Mock test or test series results' },
  { level: 'normal', text: 'Books or study material delivery status' },
  { level: 'normal', text: 'Mentor or faculty call request' },
  { level: 'low', text: 'Feedback about a lecture or faculty' },
  { level: 'none', text: 'Forwarded messages, jokes or festival wishes' },
]
