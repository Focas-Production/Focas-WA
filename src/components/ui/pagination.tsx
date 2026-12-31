'use client';

import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PAGE_SIZES, pageCount } from '@/lib/pagination';
import { cn } from '@/lib/utils';

const SIZE_OPTIONS = PAGE_SIZES.map((n) => ({
  value: String(n),
  label: String(n),
}));

/** Rows per page and page buttons under a list; see `usePagination`. */
export function Pagination({
  page,
  pageSize,
  total,
  setPage,
  setPageSize,
  disabled = false,
  className,
}: {
  /** Counts from 0. */
  page: number;
  pageSize: number;
  total: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('Pagination');
  // Every size would show the same rows.
  if (total <= PAGE_SIZES[0]) return null;

  const last = pageCount(total, pageSize) - 1;
  const buttons = [
    { label: t('first'), icon: ChevronsLeft, to: 0, off: page <= 0 },
    { label: t('previous'), icon: ChevronLeft, to: page - 1, off: page <= 0 },
    { label: t('next'), icon: ChevronRight, to: page + 1, off: page >= last },
    { label: t('last'), icon: ChevronsRight, to: last, off: page >= last },
  ];

  return (
    <nav
      aria-label={t('label')}
      className={cn(
        'text-muted-foreground flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs',
        className
      )}
    >
      <span className="tabular-nums">
        {t('showing', {
          start: Math.min(page * pageSize + 1, total),
          end: Math.min((page + 1) * pageSize, total),
          total,
        })}
      </span>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-2">
          <span>{t('perPage')}</span>
          <Select
            items={SIZE_OPTIONS}
            value={String(pageSize)}
            onValueChange={(v) => v && setPageSize(Number(v))}
          >
            <SelectTrigger size="sm" aria-label={t('perPage')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-w-20">
              {SIZE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-1">
          <span className="px-2 tabular-nums">
            {t('pageOf', { page: page + 1, pages: last + 1 })}
          </span>
          {buttons.map(({ label, icon: Icon, to, off }) => (
            <Button
              key={label}
              variant="outline"
              size="icon-sm"
              disabled={off || disabled}
              onClick={() => setPage(to)}
              aria-label={label}
              title={label}
            >
              <Icon className="size-4" />
            </Button>
          ))}
        </div>
      </div>
    </nav>
  );
}
