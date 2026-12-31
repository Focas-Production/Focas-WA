'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';

import { DEFAULT_PAGE_SIZE, isPageSize, pageCount } from '@/lib/pagination';

const storageKey = (list: string) => `wacrm:page-size:${list}`;

// Kept here too, so choosing a size works where localStorage doesn't.
const sizes = new Map<string, number>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readSize(list: string): number {
  let size = sizes.get(list);
  if (size === undefined) {
    size = DEFAULT_PAGE_SIZE;
    try {
      const stored = Number(localStorage.getItem(storageKey(list)));
      if (isPageSize(stored)) size = stored;
    } catch {
      // Private window: the default.
    }
    sizes.set(list, size);
  }
  return size;
}

function saveSize(list: string, size: number) {
  sizes.set(list, size);
  try {
    localStorage.setItem(storageKey(list), String(size));
  } catch {
    // Not remembered after a reload, that's all.
  }
  listeners.forEach((listener) => listener());
}

/**
 * Current page and rows per page of a list that is fetched page by page.
 * The size is remembered per `list` on this device. The page goes back to the
 * first when the size or `filters` change.
 */
export function usePagination(list: string, filters: unknown = null) {
  const pageSize = useSyncExternalStore(
    subscribe,
    () => readSize(list),
    () => DEFAULT_PAGE_SIZE
  );
  const key = JSON.stringify([pageSize, filters]);
  const [at, setAt] = useState({ key, page: 0 });
  if (at.key !== key) setAt({ key, page: 0 });

  const setPage = useCallback((page: number) => setAt({ key, page }), [key]);
  const setPageSize = useCallback(
    (size: number) => saveSize(list, size),
    [list]
  );
  return { page: at.key === key ? at.page : 0, pageSize, setPage, setPageSize };
}

/** The same for a list that is already loaded: `shown` is the current page. */
export function usePagedList<T>(
  list: string,
  items: readonly T[],
  filters: unknown = null
) {
  const paging = usePagination(list, filters);
  const { pageSize } = paging;
  // Deleting the last row of the last page leaves the page past the end.
  const page = Math.min(paging.page, pageCount(items.length, pageSize) - 1);
  return {
    shown: items.slice(page * pageSize, (page + 1) * pageSize),
    pager: { ...paging, page, total: items.length },
  };
}
