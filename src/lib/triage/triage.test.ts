import { describe, expect, it } from 'vitest'
import { buildTriagePrompt, buildTranscript, parseTriage } from './classify'
import { buildAlertParams, countBodyVariables, toTemplateParam } from './alert'

describe('parseTriage', () => {
  it('parses a clean JSON response', () => {
    const r = parseTriage(
      '{"priority":"high","category":"payment","summary":"Wants to pay 2nd installment today","reason":"fee payment"}',
    )
    expect(r).toEqual({
      priority: 'high',
      category: 'payment',
      summary: 'Wants to pay 2nd installment today',
      reason: 'fee payment',
    })
  })

  it('tolerates code fences and casing', () => {
    const r = parseTriage('```json\n{"priority":"LOW","category":"greeting","summary":"Said good morning","reason":"no action"}\n```')
    expect(r.priority).toBe('low')
  })

  it('falls back to normal on garbage', () => {
    const r = parseTriage('I think this is urgent')
    expect(r.priority).toBe('normal')
    expect(r.reason).toMatch(/could not be parsed/)
  })

  it('accepts "none" (no intent → no ticket)', () => {
    expect(parseTriage('{"priority":"none","category":"greeting"}').priority).toBe('none')
  })

  it('falls back to normal on an unknown priority', () => {
    expect(parseTriage('{"priority":"urgent"}').priority).toBe('normal')
  })
})

describe('prompt building', () => {
  it('includes every default rule level in the prompt', () => {
    const p = buildTriagePrompt()
    expect(p).toContain('"high" (High)')
    expect(p).toContain('"normal" (Medium)')
    expect(p).toContain('"low" (Low)')
    expect(p).toContain('"none" (No ticket)')
    expect(p).toContain('installment')
  })

  it('appends academy rules when given', () => {
    expect(buildTriagePrompt('Exam forms are high')).toContain('Exam forms are high')
    expect(buildTriagePrompt('  ')).not.toContain('Additional rules')
  })

  it('labels student vs staff turns', () => {
    const t = buildTranscript([
      { role: 'assistant', content: 'will call you around 3pm' },
      { role: 'user', content: 'Can I pay 2nd due amount today?' },
    ])
    expect(t).toContain('Staff: will call you around 3pm')
    expect(t).toContain('Student: Can I pay 2nd due amount today?')
  })
})

describe('alert params', () => {
  it('counts the highest body variable', () => {
    expect(countBodyVariables('Hi {{1}}, {{3}} and {{2}}')).toBe(3)
    expect(countBodyVariables('No vars')).toBe(0)
    expect(countBodyVariables(null)).toBe(0)
  })

  it('flattens whitespace, caps length, never empty', () => {
    expect(toTemplateParam('a\n\nb\t   c')).toBe('a b c')
    expect(toTemplateParam('   ')).toBe('-')
    expect(toTemplateParam('x'.repeat(300)).length).toBe(250)
  })

  it('fills params in the documented order', () => {
    const params = buildAlertParams(
      {
        studentName: 'Pradeep',
        studentPhone: '+917305568390',
        category: 'payment',
        summary: 'Wants to pay 2nd installment',
        latestMessage: 'Can I pay 2nd due amount today?',
      },
      3,
    )
    expect(params).toEqual(['Pradeep', '+917305568390', 'payment'])
  })
})
