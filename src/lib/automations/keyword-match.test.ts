import { describe, expect, it } from 'vitest'
import { allowedTypos, matchesKeywords, withinDistance } from './keyword-match'

const fuzzy = (text: string, ...keywords: string[]) =>
  matchesKeywords(text, { keywords, match_type: 'fuzzy' })

describe('matchesKeywords', () => {
  it('defaults to a case-insensitive contains match', () => {
    expect(matchesKeywords('Send me the PRICE list', { keywords: ['price'] })).toBe(true)
    expect(matchesKeywords('hello', { keywords: ['price'] })).toBe(false)
  })

  it('exact ignores surrounding whitespace but not extra words', () => {
    const rule = { keywords: ['workout demo videos'], match_type: 'exact' as const }
    expect(matchesKeywords('  Workout Demo Videos\n', rule)).toBe(true)
    expect(matchesKeywords('workout demo videos please', rule)).toBe(false)
  })

  it('honours case_sensitive', () => {
    const rule = { keywords: ['RTI'], case_sensitive: true }
    expect(matchesKeywords('my RTI status', rule)).toBe(true)
    expect(matchesKeywords('my rti status', rule)).toBe(false)
  })

  it.each(['contains', 'exact', 'fuzzy'] as const)('never matches blank keywords (%s)', (match_type) => {
    expect(matchesKeywords('anything', { keywords: ['', '   '], match_type })).toBe(false)
  })

  it('handles missing input', () => {
    expect(matchesKeywords('', { keywords: ['a'] })).toBe(false)
    expect(matchesKeywords('a', {})).toBe(false)
  })
})

describe('fuzzy matching', () => {
  it('tolerates typos in long words', () => {
    expect(fuzzy('what is the shedule', 'schedule')).toBe(true)
    expect(fuzzy('send workot demo vidoes', 'workout demo videos')).toBe(false) // 3 edits
    expect(fuzzy('send workot demo video', 'workout demo videos')).toBe(true) // 2 edits
  })

  it('does not blur short words', () => {
    expect(fuzzy('I will see', 'fee')).toBe(false)
    expect(fuzzy('what is the fee?', 'fee')).toBe(true)
  })

  it('matches whole words, not fragments', () => {
    expect(fuzzy('category', 'cat')).toBe(false)
  })

  it('bridges split and joined words', () => {
    expect(fuzzy('work out plan', 'workout')).toBe(true)
    expect(fuzzy('workout plan', 'work out')).toBe(true)
  })

  it('works for Tamil text and emoji keywords', () => {
    expect(fuzzy('வணக்கம் நண்பா', 'வணக்கம்')).toBe(true)
    expect(fuzzy('great 👍', '👍')).toBe(true)
  })

  it('stays fast on a very long message', () => {
    const started = performance.now()
    expect(fuzzy('lorem ipsum '.repeat(20_000), 'schedule')).toBe(false)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('withinDistance', () => {
  it.each([
    ['abc', 'abc', 0, true],
    ['abc', 'abd', 0, false],
    ['kitten', 'sitting', 3, true],
    ['kitten', 'sitting', 2, false],
    ['', 'ab', 2, true],
  ])('%s / %s within %i → %s', (a, b, max, expected) => {
    expect(withinDistance(a, b, max)).toBe(expected)
  })

  it('scales typos with length', () => {
    expect([3, 4, 7, 8].map(allowedTypos)).toEqual([0, 1, 1, 2])
  })
})
