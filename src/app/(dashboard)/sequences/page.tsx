'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ListOrdered, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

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
import { PageHeader } from '@/components/ui/page-header';
import { PageLoading } from '@/components/ui/page-loading';
import { EmptyState } from '@/components/ui/empty-state';
import { useCan } from '@/hooks/use-can';
import { usePagedList } from '@/hooks/use-pagination';
import { SEQUENCE_NAME_MAX } from '@/lib/sequences/validate';
import { cn } from '@/lib/utils';

interface Row {
  id: string;
  name: string;
  is_active: boolean;
  steps: number;
  active: number;
  completed: number;
  stopped: number;
  sent: number;
}
const NUMBERS = ['steps', 'active', 'completed', 'stopped', 'sent'] as const;

export default function SequencesPage() {
  const t = useTranslations('Sequences.list');
  const router = useRouter();
  const canEdit = useCan('send-messages');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/sequences', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      setRows((await res.json()).sequences);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!name?.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch('/api/sequences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('createError'));
      router.push(`/sequences/${json.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('createError'));
      setBusy(false);
    }
  };

  const remove = async (row: Row) => {
    const text = t(row.active > 0 ? 'deleteActiveConfirm' : 'deleteConfirm', {
      name: row.name,
      count: row.active,
    });
    if (!window.confirm(text)) return;
    try {
      const res = await fetch(`/api/sequences/${row.id}`, { method: 'DELETE' });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('deleteError'));
      setRows((all) => (all ?? []).filter((r) => r.id !== row.id));
      toast.success(t('deleted'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('deleteError'));
    }
  };

  const matching = (rows ?? []).filter((r) =>
    r.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  const { shown, pager } = usePagedList('sequences', matching, query);
  const createButton = (
    <GatedButton
      canAct={canEdit}
      gateReason="create sequences"
      onClick={() => setName('')}
    >
      <Plus className="h-4 w-4" />
      {t('create')}
    </GatedButton>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={createButton}
      />

      {failed ? (
        <div className="border-border bg-card flex flex-col items-center gap-3 rounded-xl border py-14">
          <p className="text-muted-foreground text-sm">{t('loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      ) : !rows ? (
        <PageLoading />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ListOrdered}
          title={t('emptyTitle')}
          description={t('emptyDesc')}
          action={createButton}
        />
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
                      href={`/sequences/${row.id}`}
                      className="block truncate font-medium hover:underline"
                    >
                      {row.name}
                    </Link>
                    <span
                      className={cn(
                        'mt-1 inline-block rounded-full px-2 py-0.5 text-xs',
                        row.is_active
                          ? 'bg-success/10 text-success'
                          : 'bg-muted text-muted-foreground'
                      )}
                    >
                      {t(row.is_active ? 'on' : 'off')}
                    </span>
                  </div>
                  <dl className="order-last grid w-full grid-cols-3 gap-x-4 gap-y-2 text-sm sm:order-none sm:w-auto sm:grid-cols-5 sm:text-right">
                    {NUMBERS.map((key) => (
                      <div key={key} className="sm:min-w-18">
                        <dt className="text-muted-foreground text-xs">
                          {t(`numbers.${key}`)}
                        </dt>
                        <dd className="font-medium tabular-nums">{row[key]}</dd>
                      </div>
                    ))}
                  </dl>
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void remove(row)}
                      aria-label={t('deleteLabel', { name: row.name })}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Pagination {...pager} />
        </>
      )}

      <Dialog open={name !== null} onOpenChange={(o) => !o && setName(null)}>
        <DialogContent className="bg-popover text-popover-foreground">
          <DialogHeader>
            <DialogTitle>{t('createTitle')}</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t('createDesc')}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={name ?? ''}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void create()}
            placeholder={t('namePlaceholder')}
            aria-label={t('nameLabel')}
            maxLength={SEQUENCE_NAME_MAX}
            className="bg-muted"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setName(null)} disabled={busy}>
              {t('cancel')}
            </Button>
            <Button onClick={() => void create()} disabled={!name?.trim() || busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
