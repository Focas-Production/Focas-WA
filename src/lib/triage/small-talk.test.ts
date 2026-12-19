import { describe, expect, it } from 'vitest'
import { isSmallTalk } from './small-talk'

describe('isSmallTalk — skipped (no AI)', () => {
  const yes = [
    'hi', 'Hi', 'HI', 'hii', 'hiiiii', 'hello', 'Hello sir', 'helloooo', 'hey', 'hai', 'hlo',
    'good morning', 'Good morning mam', 'Good Morning Sir!', 'gm', 'good night', 'vanakkam sir', 'namaste',
    'ok', 'OK', 'okay', 'okkk', 'Oka', 'okaa mam', 'okie', 'okies', 'Ok sir', 'ok mam.', 'k', 'kk', 'okey', 'noted', 'noted sir', 'fine', 'sure', 'alright',
    'thanks', 'Thanks!', 'thank you', 'Thank you mam', 'thank you so much sir', 'thanku', 'thankyou', 'thanx', 'tq', 'tqq', 'ty', 'thx', 'nandri',
    'ok thanks', 'ok thank you sir', 'hi good morning', 'thanks a lot', 'great thanks', 'nice', 'cool',
    '👍', '🙏', '🙏🙏', '👍🏽', '😊😊', '❤️', '👍 ok', 'ok 👍', 'thanks 🙏', '  ok  ',
    'sir', // a bare "sir" — same as a greeting; on an open ticket it's still recorded
  ]
  for (const t of yes) it(JSON.stringify(t), () => expect(isSmallTalk(t)).toBe(true))
})

describe('isSmallTalk — real intent, still goes to the AI', () => {
  const no = [
    'Can I pay 2nd installment?', 'hi can I pay 2nd installment', 'ok but my payment failed',
    'hi sir, class link not working', 'not ok', 'no', 'yes', 'yes today', 'done', 'payment done',
    'ok 2', '20000', '2nd', 'hi, fees?', 'thanks, when is the next class?', 'good morning, I have a doubt',
    'help', 'urgent',
    '?', '...', '', '   ',
    'ok '.repeat(9), // longer than 8 words
    'வணக்கம்', // other scripts → AI decides
  ]
  for (const t of no) it(JSON.stringify(t), () => expect(isSmallTalk(t)).toBe(false))

  it('null / undefined', () => {
    expect(isSmallTalk(null)).toBe(false)
    expect(isSmallTalk(undefined)).toBe(false)
  })

  it('very long text is never skipped', () => {
    expect(isSmallTalk('thank you '.repeat(10))).toBe(false)
  })
})
