import { describe, expect, it } from 'vitest';
import { countTemplatesByCategory, filterTemplates } from './template-filter';

const T = [
  { id: 1, name: 'mcq', category: 'Marketing' },
  { id: 2, name: 'live_class_allotted', category: 'Utility' },
  { id: 3, name: 'focas_otp', category: 'Authentication' },
  { id: 4, name: 'parent_class_absent', category: 'UTILITY' },
  { id: 5, name: 'Parent_Monthly_Report', category: 'utility' },
  { id: 6, name: 'legacy_no_category', category: null },
  { id: 7, name: null, category: 'Marketing' },
];
const ids = (rows: { id: number }[]) => rows.map((r) => r.id);

describe('filterTemplates', () => {
  it('returns everything for ALL with an empty search', () => {
    expect(ids(filterTemplates(T, '', 'ALL'))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('treats whitespace-only search as empty', () => {
    expect(filterTemplates(T, '   ', 'ALL')).toHaveLength(T.length);
  });

  it('matches name substrings case-insensitively and trims the query', () => {
    expect(ids(filterTemplates(T, '  PARENT ', 'ALL'))).toEqual([4, 5]);
    expect(ids(filterTemplates(T, 'class', 'ALL'))).toEqual([2, 4]);
  });

  it('matches category regardless of stored casing', () => {
    expect(ids(filterTemplates(T, '', 'UTILITY'))).toEqual([2, 4, 5]);
    expect(ids(filterTemplates(T, '', 'MARKETING'))).toEqual([1, 7]);
    expect(ids(filterTemplates(T, '', 'AUTHENTICATION'))).toEqual([3]);
  });

  it('combines category and search', () => {
    expect(ids(filterTemplates(T, 'parent', 'UTILITY'))).toEqual([4, 5]);
    expect(filterTemplates(T, 'mcq', 'UTILITY')).toEqual([]);
  });

  it('keeps rows with no category only under ALL', () => {
    expect(ids(filterTemplates(T, 'legacy', 'ALL'))).toEqual([6]);
    for (const c of ['MARKETING', 'UTILITY', 'AUTHENTICATION'] as const) {
      expect(ids(filterTemplates(T, 'legacy', c))).toEqual([]);
    }
  });

  it('does not crash on a null name and only matches it with no search', () => {
    expect(ids(filterTemplates(T, 'x', 'MARKETING'))).toEqual([]);
    expect(ids(filterTemplates(T, '', 'MARKETING'))).toContain(7);
  });

  it('treats regex/special characters literally', () => {
    expect(filterTemplates(T, '.*', 'ALL')).toEqual([]);
    expect(ids(filterTemplates(T, '_otp', 'ALL'))).toEqual([3]);
  });

  it('handles an empty list', () => {
    expect(filterTemplates([], 'abc', 'UTILITY')).toEqual([]);
  });

  it('does not mutate the input', () => {
    const copy = [...T];
    filterTemplates(T, 'parent', 'UTILITY');
    expect(T).toEqual(copy);
  });
});

describe('countTemplatesByCategory', () => {
  it('counts case-insensitively and buckets missing categories under ""', () => {
    expect(countTemplatesByCategory(T)).toEqual({
      MARKETING: 2,
      UTILITY: 3,
      AUTHENTICATION: 1,
      '': 1,
    });
  });

  it('returns an empty object for no templates', () => {
    expect(countTemplatesByCategory([])).toEqual({});
  });
});
