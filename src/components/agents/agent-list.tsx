'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  FileText,
  Languages,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { languageName, type AiAgent } from '@/lib/ai/agents';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 9;

type AgentRow = AiAgent & { documents: number };

/** The account's AI support agents: search, switch on or off, edit, delete. */
export function AgentList({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('AiAgents');
  const locale = useLocale();
  const [agents, setAgents] = useState<AgentRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/ai/agents', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      setAgents((await res.json()).agents);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (agents ?? []).filter((a) =>
      `${a.name} ${a.description ?? ''}`.toLowerCase().includes(q)
    );
  }, [agents, query]);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  // Deleting the last agent of the last page leaves `page` past the end.
  const current = Math.min(page, pages - 1);
  const shown = matching.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  const change = async (
    agent: AgentRow,
    init: RequestInit,
    apply: (rows: AgentRow[]) => AgentRow[],
    done: string
  ) => {
    setBusy(agent.id);
    try {
      const res = await fetch(`/api/ai/agents/${agent.id}`, init);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        toast.error(json?.error ?? t('saveError'));
        return;
      }
      setAgents((rows) => apply(rows ?? []));
      toast.success(done);
    } catch {
      toast.error(t('saveError'));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (agent: AgentRow, is_active: boolean) =>
    change(
      agent,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active }),
      },
      (rows) => rows.map((a) => (a.id === agent.id ? { ...a, is_active } : a)),
      t(is_active ? 'turnedOn' : 'turnedOff', { name: agent.name })
    );

  const remove = (agent: AgentRow) => {
    if (!window.confirm(t('deleteConfirm', { name: agent.name }))) return;
    void change(
      agent,
      { method: 'DELETE' },
      (rows) => rows.filter((a) => a.id !== agent.id),
      t('deleted')
    );
  };

  if (failed) {
    return (
      <div className="border-border bg-card flex flex-col items-center gap-3 rounded-xl border py-14 text-center">
        <p className="text-muted-foreground text-sm">{t('loadError')}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          {t('retry')}
        </Button>
      </div>
    );
  }
  if (!agents) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
      </div>
    );
  }

  const createLink = canEdit && (
    <Link href="/agents/new" className={cn(buttonVariants())}>
      <Plus className="h-4 w-4" />
      {t('create')}
    </Link>
  );

  if (agents.length === 0) {
    return (
      <div className="border-border bg-card/50 flex flex-col items-center rounded-xl border border-dashed px-6 py-16 text-center">
        <span className="bg-primary-soft text-primary flex h-14 w-14 items-center justify-center rounded-full">
          <Bot className="h-6 w-6" />
        </span>
        <h2 className="mt-4 font-medium">{t('emptyTitle')}</h2>
        <p className="text-muted-foreground mt-1 mb-5 max-w-md text-sm">
          {t('emptyDesc')}
        </p>
        {createLink}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
            placeholder={t('search')}
            aria-label={t('search')}
            className="bg-card pl-9"
          />
        </div>
        {createLink}
      </div>

      {matching.length === 0 ? (
        <p className="text-muted-foreground py-16 text-center text-sm">
          {t('noMatch', { query: query.trim() })}
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((agent) => (
            <li
              key={agent.id}
              className="border-border bg-card flex min-w-0 flex-col rounded-xl border p-5"
            >
              <div className="flex items-start gap-3">
                <span className="bg-primary-soft text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
                  <Bot className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/agents/${agent.id}`}
                    className="block truncate font-semibold hover:underline"
                  >
                    {agent.name}
                  </Link>
                  <p
                    className={cn(
                      'text-xs',
                      agent.is_active
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted-foreground'
                    )}
                  >
                    {t(agent.is_active ? 'on' : 'off')}
                  </p>
                </div>
                <Switch
                  checked={agent.is_active}
                  disabled={!canEdit || busy === agent.id}
                  onCheckedChange={(on) => void toggle(agent, on)}
                  aria-label={t('switchLabel', { name: agent.name })}
                />
              </div>
              <p className="text-muted-foreground mt-3 line-clamp-2 text-sm break-words">
                {agent.description || t('noDescription')}
              </p>
              <div className="border-border mt-auto flex items-center justify-between gap-2 border-t pt-3 text-xs [&:not(:first-child)]:mt-4">
                <span className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                  <span className="flex items-center gap-1">
                    <Languages className="h-3.5 w-3.5" />
                    {agent.language === 'auto'
                      ? t('languageAuto')
                      : languageName(agent.language, locale)}
                  </span>
                  <span className="flex items-center gap-1">
                    <FileText className="h-3.5 w-3.5" />
                    {t('documentCount', { count: agent.documents })}
                  </span>
                </span>
                {canEdit && (
                  <span className="flex shrink-0">
                    <Link
                      href={`/agents/${agent.id}`}
                      aria-label={t('editLabel', { name: agent.name })}
                      className={cn(
                        buttonVariants({ variant: 'ghost', size: 'icon-sm' })
                      )}
                    >
                      <Pencil className="h-4 w-4" />
                    </Link>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy === agent.id}
                      onClick={() => remove(agent)}
                      aria-label={t('deleteLabel', { name: agent.name })}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <nav
          aria-label={t('pagination')}
          className="flex items-center justify-end gap-2 text-sm"
        >
          <span className="text-muted-foreground">
            {t('pageOf', { page: current + 1, pages })}
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
            aria-label={t('previous')}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
            aria-label={t('next')}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </nav>
      )}
    </div>
  );
}
