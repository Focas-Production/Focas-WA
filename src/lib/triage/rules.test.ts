import { describe, expect, it } from 'vitest'
import {
  MAX_CUSTOM_RULES,
  customRulesPromptText,
  parseInstructions,
  serializeInstructions,
} from './rules'
import { buildTriagePrompt } from './classify'

describe('custom priority rules', () => {
  it('round-trips rules and notes', () => {
    const raw = serializeInstructions(
      [
        { level: 'high', text: 'ICAI exam form' },
        { level: 'normal', text: 'Mock test results' },
        { level: 'none', text: 'Festival wishes' },
      ],
      'Fee due date is the 5th.',
    )
    expect(raw).toBe(
      'high: ICAI exam form\nmedium: Mock test results\nnone: Festival wishes\nFee due date is the 5th.',
    )
    expect(parseInstructions(raw)).toEqual({
      rules: [
        { level: 'high', text: 'ICAI exam form' },
        { level: 'normal', text: 'Mock test results' },
        { level: 'none', text: 'Festival wishes' },
      ],
      notes: 'Fee due date is the 5th.',
    })
  })

  it('loads old free-text instructions unchanged as notes', () => {
    const old = 'Mark anything about exam registration as high.\nClass feedback is normal.'
    expect(parseInstructions(old)).toEqual({ rules: [], notes: old })
  })

  it('accepts level aliases and any casing', () => {
    const { rules } = parseInstructions('HIGH: refunds\nNormal: doubts\nNo ticket: memes\nLow : feedback')
    expect(rules.map((r) => r.level)).toEqual(['high', 'normal', 'none', 'low'])
  })

  it('drops empty rules, flattens whitespace, caps length and count', () => {
    const many = Array.from({ length: MAX_CUSTOM_RULES + 5 }, (_, i) => ({
      level: 'low' as const,
      text: `rule ${i}`,
    }))
    const raw = serializeInstructions(
      [{ level: 'high', text: '   ' }, { level: 'high', text: 'a\n  b' }, ...many],
      '',
    )!
    const { rules } = parseInstructions(raw)
    expect(rules[0]).toEqual({ level: 'high', text: 'a b' })
    expect(rules).toHaveLength(MAX_CUSTOM_RULES)
    expect(serializeInstructions([{ level: 'high', text: 'x'.repeat(500) }], '')!.length).toBe(
      'high: '.length + 200,
    )
  })

  it('returns null when there is nothing to save', () => {
    expect(serializeInstructions([], '  ')).toBeNull()
  })

  it('renders rules grouped by level as overriding instructions', () => {
    const text = customRulesPromptText('high: ICAI exam form\nhigh: Refund\nmedium: Mock test results\nNotes here')
    expect(text).toContain('OVERRIDE')
    expect(text).toContain('Use "high" (High) for: "ICAI exam form", "Refund".')
    expect(text).toContain('Use "normal" (Medium) for: "Mock test results".')
    expect(text).toContain('Other notes from the academy:\nNotes here')
    expect(text).not.toContain('"low"')
  })

  it('adds nothing to the prompt when there are no custom rules', () => {
    expect(customRulesPromptText(null)).toBe('')
    expect(buildTriagePrompt(null)).not.toContain('ACADEMY RULES')
    expect(buildTriagePrompt('high: ICAI exam form')).toContain('"ICAI exam form"')
  })
})
