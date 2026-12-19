import { describe, expect, it } from 'vitest';
import { safeNextPath } from './safe-next';

describe('safeNextPath', () => {
  it('keeps same-origin paths with query strings', () => {
    expect(safeNextPath('/settings?tab=profile')).toBe('/settings?tab=profile');
    expect(safeNextPath('/reset-password')).toBe('/reset-password');
  });

  it('falls back for missing values', () => {
    expect(safeNextPath(null)).toBe('/dashboard');
    expect(safeNextPath(undefined)).toBe('/dashboard');
    expect(safeNextPath('')).toBe('/dashboard');
  });

  it('rejects off-site and protocol-relative targets', () => {
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      'settings',
      '/ok\n//evil',
    ]) {
      expect(safeNextPath(bad)).toBe('/dashboard');
    }
  });

  it('uses the provided fallback', () => {
    expect(safeNextPath('//x', '/settings')).toBe('/settings');
  });
});
