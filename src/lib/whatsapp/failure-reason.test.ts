import { expect, it } from 'vitest';
import en from '../../../messages/en.json';
import ko from '../../../messages/ko.json';
import { EXPLAINED_CODES, explainedCode } from './failure-reason';

it.each([
  ['131049 This message was not delivered to maintain…', '131049'],
  ['Meta API error: (#132001) Template name does not exist', '132001'],
  ['131026: Message undeliverable', '131026'],
  ['131000 Something went wrong', null],
  ['Could not reach 919131049000', null],
  ['Insufficient wallet balance', null],
  ['', null],
  [null, null],
])('%s -> %s', (error, code) => {
  expect(explainedCode(error)).toBe(code);
});

it('explains every code in every language', () => {
  for (const messages of [en, ko]) {
    expect(Object.keys(messages.FailureReasons).sort()).toEqual([
      ...EXPLAINED_CODES,
    ]);
  }
});
