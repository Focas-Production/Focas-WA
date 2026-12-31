'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ClipboardList, Copy, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { BasicFields, StatusChip } from '@/components/forms/form-basics';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { GatedButton } from '@/components/ui/gated-button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { useCan } from '@/hooks/use-can';
import { usePagedList } from '@/hooks/use-pagination';
import type { FormCategory, FormStatus } from '@/lib/forms/definition';

interface Row {
  id: string;
  name: string;
  category: FormCategory;
  status: FormStatus;
  /** False for one made in WhatsApp Manager or another tool. */
  editable_here: boolean;
  triggered: number;
  completed: number;
  responses: number;
}

export default function WhatsAppFlowsPage() {
  const t = useTranslations('WhatsAppForms');
  const router = useRouter();
  const canEdit = useCan('send-messages');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<{ name: string; category: FormCategory } | null>(null);
  const [busy, setBusy] = useState<'create' | 'sync' | string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp-flows', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      setRows((await res.json()).forms);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one request; its error is shown, `after` only follows success. */
  const run = async (
    what: string,
    url: string,
    init: RequestInit,
    after: (json: Record<string, never>) => void | Promise<void>
  ) => {
    if (busy) return;
    setBusy(what);
    try {
      const res = await fetch(url, init);
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('error'));
      await after(json);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
    } finally {
      setBusy(null);
    }
  };
  const create = () =>
    draft?.name.trim() &&
    void run(
      'create',
      '/api/whatsapp-flows',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      },
      (json) => router.push(`/whatsapp-flows/${json.id}`)
    );
  const sync = () =>
    void run('sync', '/api/whatsapp-flows/sync', { method: 'POST' }, async (json) => {
      toast.success(t('synced', { added: json.added, updated: json.updated }));
      await load();
    });
  const duplicate = (row: Row) =>
    void run(row.id, `/api/whatsapp-flows/${row.id}/duplicate`, { method: 'POST' }, async () => {
      toast.success(t('duplicated'));
      await load();
    });
  const remove = (row: Row) => {
    const text = t(row.status === 'published' ? 'deletePublishedConfirm' : 'deleteConfirm', {
      name: row.name,
      count: row.responses,
    });
    if (!window.confirm(text)) return;
    void run(row.id, `/api/whatsapp-flows/${row.id}`, { method: 'DELETE' }, () => {
      setRows((all) => (all ?? []).filter((r) => r.id !== row.id));
      toast.success(t('deleted'));
    });
  };

  const q = query.trim().toLowerCase();
  const matching = (rows ?? []).filter((r) => r.name.toLowerCase().includes(q));
  const { shown, pager } = usePagedList('whatsapp-flows', matching, query);
  const createButton = (
    <GatedButton
      canAct={canEdit}
      gateReason="create WhatsApp Flows"
      onClick={() => setDraft({ name: '', category: 'LEAD_GENERATION' })}
    >
      <Plus className="h-4 w-4" />
      {t('create')}
    </GatedButton>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground mt-1 text-sm">{t('description')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button variant="outline" onClick={sync} disabled={busy !== null} title={t('syncHint')}>
              {busy === 'sync' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {t('sync')}
            </Button>
          )}
          {createButton}
        </div>
      </header>

      {failed ? (
        <div className="border-border bg-card flex flex-col items-center gap-3 rounded-xl border py-14">
          <p className="text-muted-foreground text-sm">{t('loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : !rows ? (
        <div className="flex justify-center py-20">
          <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <div className="border-border bg-card/50 flex flex-col items-center rounded-xl border border-dashed px-6 py-16 text-center">
          <span className="bg-primary-soft text-primary flex h-14 w-14 items-center justify-center rounded-full">
            <ClipboardList className="h-6 w-6" />
          </span>
          <h2 className="mt-4 font-medium">{t('emptyTitle')}</h2>
          <p className="text-muted-foreground mt-1 mb-5 max-w-md text-sm">{t('emptyDesc')}</p>
          {createButton}
        </div>
      ) : (
        <>
          <div className="relative w-full sm:w-72">
            <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('search')}
              aria-label={t('search')}
              className="bg-card pl-9"
            />
          </div>
          {shown.length === 0 ? (
            <p className="text-muted-foreground py-16 text-center text-sm">
              {t('noMatch', { query: query.trim() })}
            </p>
          ) : (
            <ul className="space-y-3">
              {shown.map((row) => (
                <li
                  key={row.id}
                  className="border-border bg-card flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border p-4"
                >
                  <div className="min-w-0 flex-1 basis-52">
                    <Link
                      href={`/whatsapp-flows/${row.id}`}
                      className="block truncate font-medium hover:underline"
                    >
                      {row.name}
                    </Link>
                    <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <StatusChip status={row.status} />
                      {t(`categories.${row.category}`)}
                      {!row.editable_here && <span>· {t('madeElsewhere')}</span>}
                    </p>
                  </div>
                  <dl className="order-last grid w-full grid-cols-3 gap-x-4 text-sm sm:order-none sm:w-auto sm:text-right">
                    {(['triggered', 'completed', 'responses'] as const).map((key) => (
                      <div key={key} className="sm:min-w-20">
                        <dt className="text-muted-foreground text-xs">{t(`numbers.${key}`)}</dt>
                        <dd className="font-medium tabular-nums">
                          {key === 'responses' && row.responses > 0 ? (
                            <Link
                              href={`/whatsapp-flows/${row.id}?tab=responses`}
                              className="text-primary hover:underline"
                            >
                              {row.responses}
                            </Link>
                          ) : (
                            row[key]
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {canEdit && (
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={!row.editable_here || busy !== null}
                        onClick={() => duplicate(row)}
                        aria-label={t('duplicateLabel', { name: row.name })}
                        title={t('duplicate')}
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={busy !== null}
                        onClick={() => remove(row)}
                        aria-label={t('deleteLabel', { name: row.name })}
                        className="text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Pagination {...pager} />
        </>
      )}

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="bg-popover text-popover-foreground">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>{t('createTitle')}</DialogTitle>
              <DialogDescription className="text-muted-foreground">
                {t('createDesc')}
              </DialogDescription>
            </DialogHeader>
            {draft && (
              <BasicFields {...draft} onChange={(patch) => setDraft({ ...draft, ...patch })} />
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={!draft?.name.trim() || busy !== null}>
                {busy === 'create' && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
