import { isValidTimeZone } from './time-of-day'
import { validateWorkingHours, type WorkingHours } from './schedule'

// ------------------------------------------------------------
// Default Actions: settings shape and validation. Client-safe.
// The sending side lives in default-replies.ts.
// ------------------------------------------------------------

export const DEFAULT_ACTION_CHANNELS = ['whatsapp', 'instagram', 'messenger'] as const
export type DefaultActionChannel = (typeof DEFAULT_ACTION_CHANNELS)[number]

/** Replies that send one Reply Material. */
export const REPLY_ACTIONS = [
  'off_hours',
  'no_agent_online',
  'welcome',
  'waiting',
  'fallback',
  'window_closing',
] as const
export type ReplyAction = (typeof REPLY_ACTIONS)[number]

export interface ReplyActionSetting {
  enabled?: boolean
  material_id?: string
  /** off_hours: also send when a rule or bot already replied. */
  always?: boolean
  /** waiting: minutes without a reply. */
  minutes?: number
}

export interface ChannelActions extends Partial<Record<ReplyAction, ReplyActionSetting>> {
  /** Reopen a closed chat when the contact writes back. */
  reopen?: { enabled?: boolean; keep_assignee?: boolean }
  /** Hand unassigned chats to a team, in turn. */
  route_new?: { enabled?: boolean; team_id?: string }
}

export interface DefaultActionSettings {
  timezone: string
  working_hours: WorkingHours | null
  actions: Partial<Record<DefaultActionChannel, ChannelActions>>
}

export const WAITING_MINUTES = { min: 1, max: 1380, default: 10 }

/** Clean settings, or the first problem in plain words. Switched-off
 *  actions may be incomplete; unknown keys are dropped. */
export function parseDefaultActions(
  body: unknown,
): { ok: true; value: DefaultActionSettings } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const timezone = typeof b.timezone === 'string' ? b.timezone : ''
  if (!isValidTimeZone(timezone)) return { ok: false, error: 'Choose a valid timezone.' }

  const working_hours = (b.working_hours ?? null) as WorkingHours | null
  if (working_hours !== null) {
    const problem = validateWorkingHours(working_hours)
    if (problem) return { ok: false, error: problem }
  }

  const input = (b.actions && typeof b.actions === 'object' ? b.actions : {}) as Record<
    string,
    Record<string, Record<string, unknown>>
  >
  const actions: DefaultActionSettings['actions'] = {}
  for (const channel of DEFAULT_ACTION_CHANNELS) {
    const from = input[channel]
    if (!from || typeof from !== 'object') continue
    const out: ChannelActions = {}
    for (const key of REPLY_ACTIONS) {
      const a = from[key]
      if (!a || typeof a !== 'object') continue
      const setting: ReplyActionSetting = { enabled: a.enabled === true }
      if (typeof a.material_id === 'string' && a.material_id) setting.material_id = a.material_id
      if (key === 'off_hours') setting.always = a.always === true
      if (key === 'waiting') {
        const minutes = Number(a.minutes ?? WAITING_MINUTES.default)
        if (
          !Number.isInteger(minutes) ||
          minutes < WAITING_MINUTES.min ||
          minutes > WAITING_MINUTES.max
        ) {
          return {
            ok: false,
            error: `Waiting time must be ${WAITING_MINUTES.min} to ${WAITING_MINUTES.max} minutes.`,
          }
        }
        setting.minutes = minutes
      }
      if (setting.enabled && !setting.material_id) {
        return { ok: false, error: 'Choose a reply for every action you switched on.' }
      }
      if (setting.enabled && key === 'off_hours' && !working_hours) {
        return { ok: false, error: 'Set your working hours to use the off-hours reply.' }
      }
      out[key] = setting
    }
    if (from.reopen && typeof from.reopen === 'object') {
      out.reopen = {
        enabled: from.reopen.enabled === true,
        keep_assignee: from.reopen.keep_assignee !== false,
      }
    }
    if (from.route_new && typeof from.route_new === 'object') {
      const team_id = from.route_new.team_id
      out.route_new = { enabled: from.route_new.enabled === true }
      if (typeof team_id === 'string' && team_id) out.route_new.team_id = team_id
      if (out.route_new.enabled && !out.route_new.team_id) {
        return { ok: false, error: 'Choose the team that receives new chats.' }
      }
    }
    actions[channel] = out
  }
  return { ok: true, value: { timezone, working_hours, actions } }
}

/** The one reply an inbound message gets, most specific first. */
export function chooseReply(
  actions: ChannelActions,
  s: {
    /** null = working hours are not set up. */
    open: boolean | null
    agentOnline: boolean
    firstMessage: boolean
    /** A chatbot, rule or the AI already replied. */
    answered: boolean
    /** An agent owns the chat. */
    assigned: boolean
  },
): ReplyAction | null {
  const on = (key: ReplyAction) => actions[key]?.enabled === true
  if (s.open === false && on('off_hours') && (!s.answered || actions.off_hours?.always)) {
    return 'off_hours'
  }
  if (s.answered) return null
  if (s.open !== false && !s.agentOnline && on('no_agent_online')) return 'no_agent_online'
  if (s.firstMessage && on('welcome')) return 'welcome'
  // Inside a live chat with a person, "I didn't understand" is noise.
  if (!s.assigned && on('fallback')) return 'fallback'
  return null
}
