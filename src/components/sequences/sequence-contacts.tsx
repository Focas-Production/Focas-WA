'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, UserPlus } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { usePagination } from '@/hooks/use-pagination';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

interface Enrollment {
  id: string;
  status: 'active' | 'completed' | 'stopped';
  end_reason: string | null;
  next_run_at: string | null;
  created_at: string;
  contact: { id: string; name: string | null; phone: string | null } | null;
  last: { status: 'sent' | 'skipped' | 'failed'; detail: string | null } | null;
}
const FILTERS = ['all', 'active', 'completed', 'stopped'] as const;
const REASONS = ['replied', 'opted_out', 'manual', 'rule'];
const SELECT =
  'min-w-0 rounded-md border border-border bg-muted px-2 py-1.5 text-sm focus:border-primary focus:outline-none disabled:opacity-60';

/** Who is in the sequence and how far they are; add by tag, take out. */
export function SequenceContacts({
  sequenceId,
  active,
  canEdit,
}: {
  sequenceId: string;
  active: boolean;
  canEdit: boolean;
}) {
  const t = useTranslations('Sequences.contacts');
  const format = useFormatter();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const { page, pageSize, setPage, setPageSize } = usePagination('sequence-contacts', filter);
  const [data, setData] = useState<{
    contacts: Enrollment[];
    total: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `/api/sequences/${sequenceId}/contacts`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${url}?status=${filter}&page=${page}&limit=${pageSize}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      if (json.contacts.length === 0 && page > 0) {
        setPage(page - 1);
        return;
      }
      setData(json);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [url, filter, page, pageSize, setPage]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void createClient()
      .from('tags')
      .select('id, name')
      .order('name')
      .then(({ data: rows }) => setTags(rows ?? []));
  }, []);

  const post = async (body: object, done: (json: Record<string, number>) => string) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('error'));
      toast.success(done(json));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
    } finally {
      setBusy(false);
    }
  };

  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as typeof filter)}
          aria-label={t('filter')}
          className={SELECT}
        >
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              {t(`status.${f}`)}
            </option>
          ))}
        </select>
        {canEdit && (
          <div className="flex min-w-0 flex-wrap gap-2">
            <select
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              aria-label={t('tag')}
              className={cn(SELECT, 'max-w-56')}
            >
              <option value="">{t('chooseTag')}</option>
              {tags.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <Button
              disabled={!tag || busy || !active}
              title={active ? undefined : t('turnOnFirst')}
              onClick={() => {
                const name = tags.find((x) => x.id === tag)?.name ?? '';
                if (window.confirm(t('addConfirm', { name }))) {
                  void post({ tag_id: tag }, (r) => t('added', { count: r.added }));
                }
              }}
            >
              <UserPlus className="h-4 w-4" />
              {t('add')}
            </Button>
          </div>
        )}
      </div>
      {canEdit && !active && (
        <p className="text-muted-foreground text-xs">{t('turnOnFirst')}</p>
      )}

      {failed ? (
        <div className="border-border bg-card flex flex-col items-center gap-3 rounded-xl border py-12">
          <p className="text-muted-foreground text-sm">{t('loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : !data ? (
        <Loader2 className="text-muted-foreground mx-auto my-12 h-5 w-5 animate-spin" />
      ) : data.contacts.length === 0 ? (
        <p className="border-border text-muted-foreground rounded-xl border border-dashed py-12 text-center text-sm">
          {t('empty')}
        </p>
      ) : (
        <ul className="border-border bg-card divide-border divide-y rounded-xl border">
          {data.contacts.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">
                  {row.contact?.name || row.contact?.phone || t('noName')}
                </p>
                <p className="text-muted-foreground truncate text-xs">
                  {row.contact?.phone} · {t('since', { date: when(row.created_at) })}
                </p>
                {row.last && row.last.status !== 'sent' && (
                  <p className="text-xs break-words text-amber-600 dark:text-amber-400">
                    {t(`last.${row.last.status}`)}: {row.last.detail}
                  </p>
                )}
              </div>
              <div className="text-xs sm:text-right">
                <p className="font-medium">{t(`status.${row.status}`)}</p>
                <p className="text-muted-foreground">
                  {row.status === 'active' && row.next_run_at
                    ? t('next', { date: when(row.next_run_at) })
                    : row.end_reason && REASONS.includes(row.end_reason)
                      ? t(`reason.${row.end_reason}`)
                      : null}
                </p>
              </div>
              {canEdit && row.status === 'active' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void post({ stop: [row.id] }, () => t('takenOut'))}
                >
                  {t('takeOut')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        setPage={setPage}
        setPageSize={setPageSize}
      />
    </div>
  );
}
