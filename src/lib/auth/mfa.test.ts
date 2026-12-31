import { describe, expect, it } from 'vitest';

import { isMfaPath, mfaNextPath, mfaRequirement } from './mfa';

describe('mfaRequirement', () => {
  it.each([
    [false, 'aal1', false, 'ok'],
    [false, 'aal1', true, 'ok'],
    [false, 'aal2', true, 'ok'],
    [true, 'aal2', true, 'ok'],
    [true, 'aal1', true, 'verify'],
    [true, 'aal1', false, 'setup'],
    [true, null, false, 'setup'],
  ] as const)(
    'required=%s aal=%s factor=%s -> %s',
    (required, aal, hasVerifiedFactor, expected) => {
      expect(mfaRequirement({ required, aal, hasVerifiedFactor })).toBe(expected);
    },
  );
});

describe('mfaNextPath', () => {
  it('keeps same-origin paths and rejects external or looping ones', () => {
    expect(mfaNextPath('/join/abc?x=1')).toBe('/join/abc?x=1');
    expect(mfaNextPath('//evil.test')).toBe('/dashboard');
    expect(mfaNextPath('/mfa?next=/inbox')).toBe('/dashboard');
    expect(mfaNextPath('/mfa/setup')).toBe('/dashboard');
    expect(mfaNextPath(null)).toBe('/dashboard');
  });

  it('only matches the mfa pages themselves', () => {
    expect(isMfaPath('/mfa')).toBe(true);
    expect(isMfaPath('/mfa/setup')).toBe(true);
    expect(isMfaPath('/mfaother')).toBe(false);
  });
});
