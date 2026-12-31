/** Page-by-page lists in the dashboard. Pages count from 0. */

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

/** PostgREST's error for a range that starts past the last row. */
export const PAST_END = 'PGRST103';

export function isPageSize(value: unknown): value is number {
  return (PAGE_SIZES as readonly unknown[]).includes(value);
}

export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

/** First and last row of a page, both included, as `.range()` takes them. */
export function pageRange(page: number, size: number): [number, number] {
  return [page * size, (page + 1) * size - 1];
}

/** ?page= and ?limit= of a dashboard API request, made safe to query with. */
export function pageParams(query: URLSearchParams): {
  size: number;
  range: [number, number];
} {
  const limit = Number(query.get('limit'));
  const size = isPageSize(limit) ? limit : DEFAULT_PAGE_SIZE;
  const page = Math.trunc(Number(query.get('page'))) || 0;
  return { size, range: pageRange(Math.min(Math.max(page, 0), 100_000), size) };
}
