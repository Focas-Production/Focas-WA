'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Columns3, Download, Loader2, Search } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { downloadBlob, toCsv } from '@/lib/csv';
import { answerColumns, type FormScreen } from '@/lib/forms/definition';
import { cn } from '@/lib/utils';

interface Response {
  id: string;
  contact_id: string | null;
  conversation_id: string | null;
  phone: string | null;
  contact_name: string | null;
  answers: Record<string, string>;
  created_at: string;
}
interface Page {
  responses: Response[];
  total: number;
  page_size: number;
}
/** Rows in one export; more than this is a job for a narrower date range. */
const EXPORT_MAX = 50_000;

/** Customers type these values: a spreadsheet must not run one as a formula. */
const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) && !/^\+?\d[\d\s-]*$/.test(v) ? `'${v}` : v);

export function FormResponses({
  formId,
  name,
  screens,
}: {
  formId: string;
  name: string;
  screens: FormScreen[] | null;
}) {
  const t = useTranslations('WhatsAppForms.responses');
  const format = useFormatter();
  const storageKey = `whatsapp-flow-columns:${formId}`;
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      if (Array.isArray(stored)) setHidden(stored.filter((x) => typeof x === 'string'));
    } catch {
      // Private window or old data: show every column.
    }
  }, [storageKey]);
  const toggle = (key: string) => {
    const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
    setHidden(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Not remembered, that's all.
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(typed.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const url = useCallback(
    (at: number, all = false) => {
      const p = new URLSearchParams({ page: String(at) });
      if (query) p.set('q', query);
      // Whole days in the reader's own time zone.
      if (from) p.set('from', new Date(`${from}T00:00:00`).toISOString());
      if (to) {
        const end = new Date(`${to}T00:00:00`);
        end.setDate(end.getDate() + 1);
        p.set('to', end.toISOString());
      }
      if (all) p.set('export', '1');
      return `/api/whatsapp-flows/${formId}/responses?${p}`;
    },
    [formId, query, from, to]
  );

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(url(page), { cache: 'no-store', signal: abort.signal });
        if (!res.ok) throw new Error(String(res.status));
        const json = await res.json();
        if (abort.signal.aborted) return;
        setData(json);
        setFailed(false);
        setLoading(false);
      } catch {
        if (abort.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      }
    })();
    return () => abort.abort();
  }, [url, page, attempt]);

  const columns = useMemo(
    () => answerColumns(screens, data?.responses.map((r) => r.answers)),
    [screens, data]
  );
  const visible = columns.filter((c) => !hidden.includes(c.key));
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows = new Map<string, Response>();
      for (let at = 0; ; at += 1) {
        const res = await fetch(url(at, true), { cache: 'no-store' });
        if (!res.ok) throw new Error();
        const part = (await res.json()) as Page;
        // By id: a new answer arriving meanwhile shifts the pages by one.
        for (const r of part.responses) rows.set(r.id, r);
        if (part.responses.length < part.page_size || rows.size >= EXPORT_MAX) break;
      }
      const all = [...rows.values()];
      const cols = answerColumns(screens, all.map((r) => r.answers)).filter(
        (c) => !hidden.includes(c.key)
      );
      const csv = toCsv([
        [t('date'), t('contact'), t('phone'), ...cols.map((c) => safeCell(c.label))],
        ...all.map((r) => [
          new Date(r.created_at).toLocaleString('sv-SE'),
          safeCell(r.contact_name ?? ''),
          r.phone ?? '',
          ...cols.map((c) => safeCell(r.answers[c.key] ?? '')),
        ]),
      ]);
      // The mark at the start makes Excel read it as UTF-8.
      downloadBlob(`${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'responses'}.csv`, `\uFEFF${csv}`);
      if (all.length >= EXPORT_MAX) toast.warning(t('exportCut', { max: EXPORT_MAX }));
    } catch {
      toast.error(t('exportError'));
    } finally {
      setExporting(false);
    }
  };

  const filtered = !!(query || from || to);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative w-full sm:w-64">
          <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
          <Input
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={t('search')}
            aria-label={t('search')}
            className="bg-card pl-9"
          />
        </div>
        {(
          [
            ['from', from, setFrom],
            ['to', to, setTo],
          ] as const
        ).map(([key, value, set]) => (
          <label key={key} className="text-muted-foreground flex min-w-0 flex-1 basis-32 flex-col text-xs sm:flex-none">
            {t(key)}
            <Input
              type="date"
              value={value}
              min={key === 'to' ? from : undefined}
              max={key === 'from' ? to : undefined}
              onChange={(e) => {
                set(e.target.value);
                setPage(0);
              }}
              className="bg-card text-foreground [color-scheme:light] dark:[color-scheme:dark]"
            />
          </label>
        ))}
        <div className="flex gap-2 sm:ml-auto">
          <Button
            variant="outline"
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
            disabled={columns.length === 0}
          >
            <Columns3 className="h-4 w-4" />
            {t('columns')}
          </Button>
          <Button
            variant="outline"
            onClick={() => void exportCsv()}
            disabled={exporting || !data?.total}
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {t('export')}
          </Button>
        </div>
      </div>
      {choosing && (
        <fieldset className="border-border bg-card flex flex-wrap gap-x-5 gap-y-2 rounded-xl border p-4 text-sm">
          <legend className="sr-only">{t('columns')}</legend>
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-primary"
                checked={!hidden.includes(c.key)}
                onChange={() => toggle(c.key)}
              />
              {c.label}
            </label>
          ))}
        </fieldset>
      )}

      {failed ? (
        <div className="border-border bg-card flex flex-col items-center gap-3 rounded-xl border py-12">
          <p className="text-muted-foreground text-sm">{t('loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t('retry')}
          </Button>
        </div>
      ) : !data ? (
        <Loader2 className="text-muted-foreground mx-auto my-12 h-5 w-5 animate-spin" />
      ) : data.responses.length === 0 ? (
        <p className="border-border text-muted-foreground rounded-xl border border-dashed py-12 text-center text-sm">
          {t(filtered ? 'noMatch' : 'empty')}
        </p>
      ) : (
        <div
          aria-busy={loading}
          className={cn(
            'border-border bg-card overflow-x-auto rounded-xl border transition-opacity',
            loading && 'opacity-50'
          )}
        >
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-muted-foreground text-xs">
              <tr>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t('contact')}</th>
                {visible.map((c) => (
                  <th key={c.key} className="max-w-56 truncate px-4 py-2.5 font-medium">
                    {c.label}
                  </th>
                ))}
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t('date')}</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {data.responses.map((r) => {
                const who = (
                  <>
                    <span className="block font-medium">{r.contact_name || r.phone || t('noName')}</span>
                    <span className="text-muted-foreground block text-xs">{r.phone}</span>
                  </>
                );
                return (
                  <tr key={r.id} className="align-top">
                    <td className="px-4 py-3 whitespace-nowrap">
                      {r.conversation_id ? (
                        <Link href={`/inbox?c=${r.conversation_id}`} className="hover:underline">
                          {who}
                        </Link>
                      ) : (
                        who
                      )}
                    </td>
                    {visible.map((c) => (
                      <td key={c.key} className="max-w-72 min-w-32 px-4 py-3 break-words">
                        {r.answers[c.key] ?? <span className="text-muted-foreground">—</span>}
                      </td>
                    ))}
                    <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                      {when(r.created_at)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 && (
        <nav aria-label={t('pages')} className="flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground mr-auto">{t('total', { count: data.total })}</span>
          {pages > 1 && (
            <>
              <span className="text-muted-foreground">{t('pageOf', { page: page + 1, pages })}</span>
              <Button
                variant="outline"
                size="icon-sm"
                disabled={page === 0 || loading}
                onClick={() => setPage(page - 1)}
                aria-label={t('previous')}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                disabled={page >= pages - 1 || loading}
                onClick={() => setPage(page + 1)}
                aria-label={t('nextPage')}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </>
          )}
        </nav>
      )}
    </div>
  );
}
