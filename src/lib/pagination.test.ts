import { describe, expect, it } from 'vitest';

import { pageCount, pageParams, pageRange } from './pagination';

const params = (query: string) => pageParams(new URLSearchParams(query));

describe('pageCount', () => {
  it('rounds up, and an empty list still has one page', () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(25, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
    expect(pageCount(1788, 25)).toBe(72);
  });
});

describe('pageRange', () => {
  it('gives neighbouring pages that neither overlap nor leave a gap', () => {
    expect(pageRange(0, 25)).toEqual([0, 24]);
    expect(pageRange(1, 25)).toEqual([25, 49]);
  });
});

describe('pageParams', () => {
  it('reads page and limit', () => {
    expect(params('page=2&limit=50')).toEqual({ size: 50, range: [100, 149] });
  });

  it('falls back to the first page of 25', () => {
    const first = { size: 25, range: [0, 24] };
    expect(params('')).toEqual(first);
    expect(params('page=abc&limit=abc')).toEqual(first);
    expect(params('page=-3&limit=0')).toEqual(first);
    // Only the offered sizes: nobody can ask for the whole table at once.
    expect(params('limit=1000000')).toEqual(first);
    expect(params('page=Infinity').range[0]).toBe(2_500_000);
  });
});
