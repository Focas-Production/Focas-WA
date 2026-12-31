'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  FileText,
  HelpCircle,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Upload,
  UserPlus,
  Workflow,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  ChatbotList,
  type ChatbotRow,
  type ChatbotStats,
} from '@/components/flows/chatbot-list';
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
import { MAX_IMPORT_BYTES } from '@/lib/flows/transfer';
import { cn } from '@/lib/utils';

interface TemplateSummary {
  slug: string;
  name: string;
  description: string;
  icon: string;
  node_count: number;
}

const TEMPLATE_ICONS: Record<string, typeof FileText> = {
  MessageSquare,
  HelpCircle,
  UserPlus,
};

/** Error text from the API, or the given fallback. */
async function failure(res: Response, fallback: string): Promise<Error> {
  const json = await res.json().catch(() => null);
  return new Error(json?.error ?? fallback);
}

export default function ChatbotsPage() {
  const router = useRouter();
  const canEdit = useCan('send-messages');
  const t = useTranslations('Flows.list');
  const [flows, setFlows] = useState<ChatbotRow[]>([]);
  const [stats, setStats] = useState<Map<string, ChatbotStats>>(new Map());
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'yours' | 'library'>('yours');
  const [query, setQuery] = useState('');
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [flowsRes, statsRes, templatesRes] = await Promise.all([
        fetch('/api/flows', { cache: 'no-store' }),
        fetch('/api/flows/stats', { cache: 'no-store' }),
        fetch('/api/flows/templates'),
      ]);
      if (!flowsRes.ok) throw new Error(String(flowsRes.status));
      setFlows((await flowsRes.json()).flows ?? []);
      // The list is still useful without its numbers.
      if (statsRes.ok) {
        const rows = (await statsRes.json()).stats as (ChatbotStats & {
          flow_id: string;
        })[];
        setStats(new Map(rows.map((r) => [r.flow_id, r])));
      }
      if (templatesRes.ok) {
        setTemplates((await templatesRes.json()).templates ?? []);
      }
    } catch {
      toast.error(t('loadError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flows;
    return flows.filter((f) =>
      [f.name, f.description ?? '', ...(f.trigger_config?.keywords ?? [])].some(
        (text) => text.toLowerCase().includes(q)
      )
    );
  }, [flows, query]);
  const { shown, pager } = usePagedList('chatbots', matching, query);

  /** Run one create-like request, then open the new chatbot. */
  const create = async (url: string, body: string, fallback: string) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!res.ok) throw await failure(res, fallback);
      const { flow } = (await res.json()) as { flow: ChatbotRow };
      router.push(`/flows/${flow.id}`);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const createBlank = () => {
    if (!name?.trim() || busy) return;
    void create(
      '/api/flows',
      JSON.stringify({
        name: name.trim(),
        trigger_type: 'keyword',
        trigger_config: { keywords: [] },
      }),
      t('createError')
    );
  };

  const importFile = async (file: File) => {
    if (file.size > MAX_IMPORT_BYTES) {
      toast.error(t('importTooLarge'));
      return;
    }
    if (await create('/api/flows/import', await file.text(), t('importError'))) {
      toast.success(t('importSuccess'));
    }
  };

  const duplicate = async (flow: ChatbotRow) => {
    try {
      const res = await fetch(`/api/flows/${flow.id}/duplicate`, {
        method: 'POST',
      });
      if (!res.ok) throw await failure(res, t('duplicateError'));
      toast.success(t('duplicateSuccess'));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('duplicateError'));
    }
  };

  const remove = async (flow: ChatbotRow) => {
    if (!window.confirm(t('deleteConfirm', { name: flow.name }))) return;
    try {
      const res = await fetch(`/api/flows/${flow.id}`, { method: 'DELETE' });
      if (!res.ok) throw await failure(res, t('deleteError'));
      setFlows((prev) => prev.filter((f) => f.id !== flow.id));
      toast.success(t('deleteSuccess'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('deleteError'));
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {t('description')}
          </p>
        </div>
        <div className="flex gap-2">
          <GatedButton
            canAct={canEdit}
            gateReason="import chatbots"
            variant="outline"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            <Upload className="h-4 w-4" />
            {t('import')}
          </GatedButton>
          <GatedButton
            canAct={canEdit}
            gateReason="create chatbots"
            onClick={() => setName('')}
          >
            <Plus className="h-4 w-4" />
            {t('newFlow')}
          </GatedButton>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label={t('import')}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void importFile(file);
          }}
        />
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          className="border-border bg-muted inline-flex rounded-lg border p-0.5"
        >
          {(['yours', 'library'] as const).map((id) => (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                tab === id
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t(id === 'yours' ? 'tabYours' : 'tabLibrary')}
              {id === 'yours' && !loading && (
                <span className="text-muted-foreground ml-1.5 text-xs">
                  {flows.length}
                </span>
              )}
            </button>
          ))}
        </div>
        {tab === 'yours' && flows.length > 0 && (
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
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-20">
          <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
        </div>
      ) : tab === 'library' ? (
        <section>
          <p className="text-muted-foreground mb-4 text-sm">
            {t('libraryDesc')}
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {templates.map((tpl) => {
              const Icon = TEMPLATE_ICONS[tpl.icon] ?? FileText;
              return (
                <article
                  key={tpl.slug}
                  className="border-border bg-card flex flex-col rounded-xl border p-5"
                >
                  <span className="bg-primary-soft text-primary flex h-10 w-10 items-center justify-center rounded-lg">
                    <Icon className="h-5 w-5" />
                  </span>
                  <h2 className="mt-3 font-semibold">{tpl.name}</h2>
                  <p className="text-muted-foreground mt-1 text-sm">
                    {tpl.description}
                  </p>
                  <div className="mt-auto flex items-center justify-between pt-4">
                    <span className="text-muted-foreground text-xs">
                      {t('nodeCount', { count: tpl.node_count })}
                    </span>
                    <GatedButton
                      canAct={canEdit}
                      gateReason="create chatbots"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void create(
                          '/api/flows',
                          JSON.stringify({ template_slug: tpl.slug }),
                          t('cloneError')
                        )
                      }
                    >
                      {t('use')}
                    </GatedButton>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : flows.length === 0 ? (
        <div className="border-border bg-card/50 flex flex-col items-center rounded-xl border border-dashed px-6 py-16 text-center">
          <span className="bg-muted flex h-14 w-14 items-center justify-center rounded-full">
            <Workflow className="text-muted-foreground h-6 w-6" />
          </span>
          <h2 className="mt-4 font-medium">{t('emptyTitle')}</h2>
          <p className="text-muted-foreground mt-1 max-w-md text-sm">
            {t('emptyDesc')}
          </p>
          <GatedButton
            canAct={canEdit}
            gateReason="create chatbots"
            onClick={() => setName('')}
            className="mt-5"
          >
            <Plus className="h-4 w-4" />
            {t('createFirst')}
          </GatedButton>
        </div>
      ) : shown.length === 0 ? (
        <p className="text-muted-foreground py-16 text-center text-sm">
          {t('noMatch', { query: query.trim() })}
        </p>
      ) : (
        <>
          <ChatbotList
            flows={shown}
            stats={stats}
            canEdit={canEdit}
            onDuplicate={(f) => void duplicate(f)}
            onDelete={(f) => void remove(f)}
          />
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
            onKeyDown={(e) => e.key === 'Enter' && createBlank()}
            placeholder={t('placeholderName')}
            aria-label={t('nameLabel')}
            maxLength={200}
            className="bg-muted"
          />
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setName(null)}
              disabled={busy}
            >
              {t('cancel')}
            </Button>
            <Button onClick={createBlank} disabled={!name?.trim() || busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('createBlank')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
