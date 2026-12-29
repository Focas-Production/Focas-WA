import type { SupabaseClient } from '@supabase/supabase-js'

/** Named AI support agents. Safe to import from the browser. */

export const AGENT_NAME_MAX = 80
export const AGENT_DESCRIPTION_MAX = 250
export const AGENT_INSTRUCTIONS_MAX = 8000
export const MAX_AGENTS = 50

/** 'auto' answers in whatever language the customer writes. */
export const AGENT_LANGUAGES = [
  'auto', 'en', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'ur',
  'ar', 'de', 'es', 'fr', 'id', 'it', 'ja', 'ko', 'ms', 'nl', 'pl', 'pt',
  'ru', 'th', 'tr', 'vi', 'zh',
] as const

/** English name of a language code, for the prompt. */
export function languageName(code: string, locale = 'en'): string {
  return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
}

export interface AiAgent {
  id: string
  name: string
  description: string | null
  language: string
  instructions: string | null
  is_active: boolean
}

export const AGENT_COLUMNS =
  'id, name, description, language, instructions, is_active'

export async function loadAgent(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<AiAgent | null> {
  const { data, error } = await db
    .from('ai_agents')
    .select(AGENT_COLUMNS)
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as AiAgent | null
}

type Parsed =
  | { ok: true; value: Partial<Omit<AiAgent, 'id'>> }
  | { ok: false; error: string }

/** Checks a create or update body. Only the fields present are returned. */
export function parseAgent(body: unknown, mode: 'create' | 'update'): Parsed {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const value: Partial<Omit<AiAgent, 'id'>> = {}
  const bad = (error: string): Parsed => ({ ok: false, error })

  if (mode === 'create' || b.name !== undefined) {
    const name = typeof b.name === 'string' ? b.name.trim() : ''
    if (!name) return bad('Give the agent a name.')
    if (name.length > AGENT_NAME_MAX) {
      return bad(`Name must be ${AGENT_NAME_MAX} characters or fewer.`)
    }
    value.name = name
  }
  for (const [key, max, label] of [
    ['description', AGENT_DESCRIPTION_MAX, 'Description'],
    ['instructions', AGENT_INSTRUCTIONS_MAX, 'Instructions'],
  ] as const) {
    if (b[key] === undefined) continue
    if (b[key] !== null && typeof b[key] !== 'string') return bad(`${label} must be text.`)
    const text = ((b[key] as string | null) ?? '').trim()
    if (text.length > max) return bad(`${label} must be ${max} characters or fewer.`)
    value[key] = text || null
  }
  if (b.language !== undefined) {
    if (!(AGENT_LANGUAGES as readonly unknown[]).includes(b.language)) {
      return bad('Choose a language from the list.')
    }
    value.language = b.language as string
  }
  if (b.is_active !== undefined) {
    if (typeof b.is_active !== 'boolean') return bad('is_active must be true or false.')
    value.is_active = b.is_active
  }
  if (Object.keys(value).length === 0) return bad('Nothing to change.')
  return { ok: true, value }
}
