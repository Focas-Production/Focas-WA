import { describe, expect, it } from 'vitest'
import { AGENT_LANGUAGES, languageName, parseAgent } from './agents'
import { chunkText } from './chunk'
import { buildSystemPrompt } from './defaults'

describe('parseAgent', () => {
  it('trims, and turns empty text into null', () => {
    expect(parseAgent({ name: ' Fees ', description: '  ', language: 'ta', extra: 1 }, 'create')).toEqual({
      ok: true,
      value: { name: 'Fees', description: null, language: 'ta' },
    })
  })
  it('updates only what is sent', () => {
    expect(parseAgent({ is_active: true }, 'update')).toEqual({ ok: true, value: { is_active: true } })
  })
  it.each([
    [null, 'create'],
    [{ name: ' ' }, 'create'],
    [{ name: 'a'.repeat(81) }, 'create'],
    [{ name: 'a', description: 'x'.repeat(251) }, 'create'],
    [{ name: 'a', instructions: 'x'.repeat(8001) }, 'create'],
    [{ name: 'a', language: 'klingon' }, 'create'],
    [{ name: 'a', description: 5 }, 'create'],
    [{ is_active: 'yes' }, 'update'],
    [{ name: '' }, 'update'],
    [{}, 'update'],
  ] as const)('refuses %j on %s', (body, mode) => {
    expect(parseAgent(body, mode).ok).toBe(false)
  })
  it('has a readable name for every language', () => {
    for (const code of AGENT_LANGUAGES.slice(1)) expect(languageName(code)).not.toBe(code)
  })
})

describe('buildSystemPrompt with an agent', () => {
  const agent = { name: 'Fees', language: 'ta', instructions: 'Ask for the course first.' }
  it('adds the agent to the account context', () => {
    const p = buildSystemPrompt({ userPrompt: 'We are a school.', mode: 'auto_reply', agent })
    expect(p).toContain('always reply in Tamil')
    expect(p).not.toContain('same language the customer')
    expect(p).toContain('We are a school.')
    expect(p).toContain('Ask for the course first.')
  })
  it('keeps the general behaviour without one', () => {
    const p = buildSystemPrompt({ userPrompt: null, mode: 'draft' })
    expect(p).toContain('reply in the same language the customer is writing in')
    expect(p).not.toContain("business's agent")
  })
})

describe('chunkText on long paragraphs', () => {
  it('cuts between sentences or words, and loses nothing', () => {
    const text = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    const out = chunkText(text, { maxChars: 500 })
    expect(out.every((c) => c.length <= 500 && c.endsWith('.'))).toBe(true)
    expect(out.join(' ')).toBe(text)
  })
  it('never cuts an emoji in half', () => {
    expect(chunkText('😀'.repeat(300), { maxChars: 101 }).join('')).toBe('😀'.repeat(300))
  })
})
