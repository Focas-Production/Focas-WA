'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  Globe,
  Info,
  Loader2,
  RefreshCw,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/** Same as MAX_FILE_BYTES on the server, which has the last word. */
const MAX_FILE_MB = 8;

interface Doc {
  id: string;
  title: string;
  source: 'text' | 'file' | 'webpage';
  source_url: string | null;
  updated_at: string;
}
const ICONS = { text: Type, file: FileText, webpage: Globe };
type Source = Doc['source'];

/** What one agent knows: files, webpages and typed text. */
export function AgentKnowledge({
  agentId,
  canEdit,
}: {
  agentId: string;
  canEdit: boolean;
}) {
  const t = useTranslations('AiAgents.knowledge');
  const format = useFormatter();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Source>('file');
  const [adding, setAdding] = useState<string | null>(null);
  const [busyDoc, setBusyDoc] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/ai/knowledge?agent_id=${agentId}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(String(res.status));
      setDocs((await res.json()).documents);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [agentId]);
  useEffect(() => {
    void load();
  }, [load]);

  /** True when the request succeeded. Shows the outcome either way. */
  const send = async (
    path: string,
    init: RequestInit,
    success: string,
    prefix = ''
  ): Promise<boolean> => {
    try {
      const res = await fetch(`/api/ai/knowledge${path}`, init);
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(prefix + (json?.error ?? t('error')));
        return false;
      }
      if (json?.warning) toast.warning(prefix + json.warning);
      else toast.success(success);
      return true;
    } catch {
      toast.error(prefix + t('error'));
      return false;
    }
  };
  const json = (body: Record<string, unknown>): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, agent_id: agentId }),
  });

  const upload = async (files: File[]) => {
    if (adding) return;
    for (const file of files) {
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        toast.error(`${file.name}: ${t('tooLarge', { mb: MAX_FILE_MB })}`);
        continue;
      }
      setAdding(file.name);
      const form = new FormData();
      form.set('file', file);
      form.set('agent_id', agentId);
      await send(
        '/upload',
        { method: 'POST', body: form },
        t('added', { name: file.name }),
        `${file.name}: `
      );
    }
    setAdding(null);
    void load();
  };

  const addPage = async () => {
    if (!url.trim() || adding) return;
    setAdding(url.trim());
    if (
      await send('/webpage', json({ url }), t('added', { name: url.trim() }))
    ) {
      setUrl('');
      void load();
    }
    setAdding(null);
  };

  const addText = async () => {
    if (!title.trim() || !content.trim() || adding) return;
    setAdding(title.trim());
    if (
      await send('', json({ title, content }), t('added', { name: title.trim() }))
    ) {
      setTitle('');
      setContent('');
      void load();
    }
    setAdding(null);
  };

  const onDoc = async (doc: Doc, action: 'refresh' | 'delete') => {
    if (
      action === 'delete' &&
      !window.confirm(t('deleteConfirm', { name: doc.title }))
    ) {
      return;
    }
    setBusyDoc(doc.id);
    const ok =
      action === 'delete'
        ? await send(`/${doc.id}`, { method: 'DELETE' }, t('deleted'))
        : await send(`/${doc.id}/refresh`, { method: 'POST' }, t('refreshed'));
    if (ok) await load();
    setBusyDoc(null);
  };

  return (
    <div className="space-y-5">
      <p className="bg-muted text-muted-foreground flex gap-2 rounded-lg px-3 py-2.5 text-xs">
        <Info className="mt-px h-4 w-4 shrink-0" />
        {t('changeNote')}
      </p>

      {canEdit && (
        <div className="space-y-3">
          <div
            role="tablist"
            className="border-border bg-muted inline-flex max-w-full rounded-lg border p-0.5"
          >
            {(['file', 'webpage', 'text'] as const).map((id) => {
              const Icon = ICONS[id];
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={cn(
                    'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                    tab === id
                      ? 'bg-card text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(`tabs.${id}`)}
                </button>
              );
            })}
          </div>

          {tab === 'file' && (
            <>
              <button
                type="button"
                disabled={!!adding}
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  void upload([...e.dataTransfer.files]);
                }}
                className={cn(
                  'border-border hover:border-primary/60 flex w-full flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-8 text-center transition-colors disabled:opacity-70',
                  dragging && 'border-primary bg-primary-soft'
                )}
              >
                {adding ? (
                  <Loader2 className="text-primary h-6 w-6 animate-spin" />
                ) : (
                  <Upload className="text-primary h-6 w-6" />
                )}
                <span className="mt-1 max-w-full truncate text-sm font-medium">
                  {adding ? t('reading', { name: adding }) : t('dropFiles')}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t('fileHint', { mb: MAX_FILE_MB })}
                </span>
              </button>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept=".pdf,.txt,.md,.csv"
                aria-label={t('dropFiles')}
                className="hidden"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  void upload(files);
                }}
              />
            </>
          )}

          {tab === 'webpage' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void addPage();
              }}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  inputMode="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/fees"
                  aria-label={t('urlLabel')}
                  className="bg-card"
                />
                <Button type="submit" disabled={!url.trim() || !!adding}>
                  {adding && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('addPage')}
                </Button>
              </div>
              <p className="text-muted-foreground mt-2 text-xs">
                {t('urlHint')}
              </p>
            </form>
          )}

          {tab === 'text' && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void addText();
              }}
            >
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('titlePlaceholder')}
                aria-label={t('titlePlaceholder')}
                maxLength={200}
                className="bg-card"
              />
              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t('contentPlaceholder')}
                aria-label={t('contentPlaceholder')}
                rows={6}
                className="bg-card max-h-96"
              />
              <Button
                type="submit"
                disabled={!title.trim() || !content.trim() || !!adding}
              >
                {adding && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('addText')}
              </Button>
            </form>
          )}
        </div>
      )}

      <section>
        <h3 className="mb-2 text-sm font-medium">
          {t('listTitle')}
          {docs && docs.length > 0 && (
            <span className="text-muted-foreground ml-1.5 text-xs">
              {docs.length}
            </span>
          )}
        </h3>
        {failed ? (
          <div className="border-border flex items-center justify-between gap-3 rounded-lg border px-3 py-3 text-sm">
            <span className="text-muted-foreground">{t('loadError')}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              {t('retry')}
            </Button>
          </div>
        ) : !docs ? (
          <Loader2 className="text-muted-foreground mx-auto my-6 h-5 w-5 animate-spin" />
        ) : docs.length === 0 ? (
          <p className="border-border text-muted-foreground rounded-lg border border-dashed px-3 py-6 text-center text-sm">
            {t('empty')}
          </p>
        ) : (
          <ul className="border-border divide-border divide-y rounded-lg border">
            {docs.map((doc) => {
              const Icon = ICONS[doc.source] ?? FileText;
              const busy = busyDoc === doc.id;
              return (
                <li key={doc.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Icon className="text-muted-foreground h-4 w-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{doc.title}</p>
                    <p className="text-muted-foreground truncate text-xs">
                      {doc.source_url
                        ? `${doc.source_url.replace(/^https?:\/\//, '')} · `
                        : ''}
                      {t('updated', {
                        date: format.dateTime(new Date(doc.updated_at), {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        }),
                      })}
                    </p>
                  </div>
                  {doc.source_url && (
                    <a
                      href={doc.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t('open', { name: doc.title })}
                      className="text-muted-foreground hover:text-foreground hidden p-1.5 sm:block"
                    >
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}
                  {canEdit && (
                    <span className="flex shrink-0">
                      {doc.source === 'webpage' && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={!!busyDoc}
                          onClick={() => void onDoc(doc, 'refresh')}
                          aria-label={t('refresh', { name: doc.title })}
                          title={t('refreshHint')}
                        >
                          <RefreshCw
                            className={cn('h-4 w-4', busy && 'animate-spin')}
                          />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={!!busyDoc}
                        onClick={() => void onDoc(doc, 'delete')}
                        aria-label={t('delete', { name: doc.title })}
                        className="text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
