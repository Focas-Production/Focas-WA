import { isValidTimeZone } from '@/lib/automations/time-of-day'

/** Sequences (drip campaigns). Safe to import from the browser. */

export const SEQUENCE_NAME_MAX = 120
export const MAX_SEQUENCE_STEPS = 50
export const MAX_DELAY_MINUTES = 365 * 24 * 60
/** WhatsApp only delivers free text within this long of the last message
 *  from the customer. */
export const REPLY_WINDOW_MINUTES = 24 * 60

export const SEQUENCE_STEP_TYPES = ['send_template', 'send_message', 'send_material'] as const
export type SequenceStepType = (typeof SEQUENCE_STEP_TYPES)[number]

export interface SequenceStep {
  /** Kept across saves, so people already waiting for it still get it. */
  id?: string
  delay_minutes: number
  step_type: SequenceStepType
  step_config: Record<string, unknown>
}

export interface SequenceInput {
  name: string
  is_active: boolean
  stop_on_reply: boolean
  send_from: string | null
  send_to: string | null
  timezone: string | null
  steps: SequenceStep[]
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const filled = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

/** What is missing from one step, or null. */
export function stepProblem(step: Pick<SequenceStep, 'step_type' | 'step_config'>): string | null {
  const c = step.step_config
  switch (step.step_type) {
    case 'send_template': {
      if (!filled(c.template_name)) return 'Choose a template.'
      const empty = Object.entries((c.variables ?? {}) as Record<string, unknown>).find(
        ([, v]) => !filled(v),
      )
      return empty ? `Fill in the template value {{${empty[0]}}}.` : null
    }
    case 'send_message':
      if (!filled(c.text)) return 'Write the message.'
      return c.text.length > 4096 ? 'The message is longer than 4,096 characters.' : null
    case 'send_material':
      return filled(c.material_id) ? null : 'Choose a reply material.'
  }
}

type Parsed = { ok: true; value: SequenceInput } | { ok: false; error: string }

/** Checks a full save. A switched-off sequence may still be incomplete. */
export function parseSequence(body: unknown): Parsed {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const bad = (error: string): Parsed => ({ ok: false, error })

  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name) return bad('Give the sequence a name.')
  if (name.length > SEQUENCE_NAME_MAX) {
    return bad(`Name must be ${SEQUENCE_NAME_MAX} characters or fewer.`)
  }

  let hours: Pick<SequenceInput, 'send_from' | 'send_to' | 'timezone'> = {
    send_from: null,
    send_to: null,
    timezone: null,
  }
  if (b.send_from || b.send_to) {
    const from = String(b.send_from ?? '').slice(0, 5)
    const to = String(b.send_to ?? '').slice(0, 5)
    if (!TIME.test(from) || !TIME.test(to)) return bad('Set both sending times.')
    if (from === to) return bad('The two sending times must differ.')
    if (typeof b.timezone !== 'string' || !isValidTimeZone(b.timezone)) {
      return bad('Choose a time zone.')
    }
    hours = { send_from: from, send_to: to, timezone: b.timezone }
  }

  if (!Array.isArray(b.steps)) return bad('steps must be a list.')
  if (b.steps.length > MAX_SEQUENCE_STEPS) {
    return bad(`A sequence can have at most ${MAX_SEQUENCE_STEPS} messages.`)
  }
  const is_active = b.is_active === true
  if (is_active && b.steps.length === 0) return bad('Add a message before turning it on.')

  const steps: SequenceStep[] = []
  for (const [i, raw] of (b.steps as unknown[]).entries()) {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (!(SEQUENCE_STEP_TYPES as readonly unknown[]).includes(s.step_type)) {
      return bad(`Message ${i + 1}: unknown kind.`)
    }
    const delay = s.delay_minutes
    if (!Number.isInteger(delay) || (delay as number) < 0 || (delay as number) > MAX_DELAY_MINUTES) {
      return bad(`Message ${i + 1}: the wait must be between 0 minutes and 365 days.`)
    }
    const step: SequenceStep = {
      ...(typeof s.id === 'string' && { id: s.id }),
      delay_minutes: delay as number,
      step_type: s.step_type as SequenceStepType,
      step_config:
        s.step_config && typeof s.step_config === 'object' && !Array.isArray(s.step_config)
          ? (s.step_config as Record<string, unknown>)
          : {},
    }
    const problem = is_active ? stepProblem(step) : null
    if (problem) return bad(`Message ${i + 1}: ${problem}`)
    steps.push(step)
  }
  const ids = steps.flatMap((s) => s.id ?? [])
  if (new Set(ids).size !== ids.length) return bad('Two messages have the same id.')

  return {
    ok: true,
    value: { name, is_active, stop_on_reply: b.stop_on_reply !== false, ...hours, steps },
  }
}

/** Messages free text can't reach: the wait since the start, during which the
 *  customer may not have written, is a day or more. */
export function beyondReplyWindow(steps: Pick<SequenceStep, 'delay_minutes' | 'step_type'>[]): boolean[] {
  let total = 0
  return steps.map((s) => {
    total += s.delay_minutes
    return s.step_type !== 'send_template' && total >= REPLY_WINDOW_MINUTES
  })
}
