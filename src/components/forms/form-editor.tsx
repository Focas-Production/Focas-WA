'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Copy, Loader2, Rocket } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button, buttonVariants } from '@/components/ui/button';
import { useCan } from '@/hooks/use-can';
import {
  formProblems,
  type FormCategory,
  type FormScreen,
  type FormStatus,
} from '@/lib/forms/definition';
import { cn } from '@/lib/utils';
import { BasicFields, StatusChip } from './form-basics';
import { FormBuilder, blankScreen, toDrafts, toScreens, type ScreenDraft } from './form-builder';
import { FormResponses } from './form-responses';

interface Loaded {
  id: string;
  name: string;
  category: FormCategory;
  status: FormStatus;
  screens: FormScreen[] | null;
}
type Tab = 'questions' | 'responses';

export function FormEditor({ id, initialTab }: { id: string; initialTab: Tab }) {
  const t = useTranslations('WhatsAppForms');
  const router = useRouter();
  const canEdit = useCan('send-messages');
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [form, setForm] = useState<Loaded | null>(null);
  const [usedBy, setUsedBy] = useState<string[]>([]);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [basics, setBasics] = useState<{ name: string; category: FormCategory }>({
    name: '',
    category: 'OTHER',
  });
  const [screens, setScreens] = useState<ScreenDraft[]>([]);
  const [saved, setSaved] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // Built from the same local shape every time, so nothing but an edit differs.
  const current = useMemo(
    () => JSON.stringify([basics.name.trim(), basics.category, toScreens(screens)]),
    [basics, screens]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/whatsapp-flows/${id}`, { cache: 'no-store' });
        if (cancelled) return;
        if (!res.ok) return setState(res.status === 404 ? 'missing' : 'failed');
        const json = await res.json();
        if (cancelled) return;
        const loaded = json.form as Loaded;
        const drafts = loaded.screens?.length ? toDrafts(loaded.screens) : [blankScreen()];
        setForm(loaded);
        setBasics({ name: loaded.name, category: loaded.category });
        setScreens(drafts);
        setSaved(JSON.stringify([loaded.name.trim(), loaded.category, toScreens(drafts)]));
        setUsedBy(json.used_by);
        if (!loaded.screens) setTab('responses');
        setState('ready');
      } catch {
        if (!cancelled) setState('failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const editable = canEdit && form?.status === 'draft' && form.screens !== null;
  const dirty = editable && current !== saved;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (state !== 'ready' || !form) {
    return (
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        {state === 'loading' ? (
          <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
        ) : (
          <>
            <p className="text-muted-foreground text-sm">
              {t(state === 'missing' ? 'missing' : 'loadError')}
            </p>
            <Link
              href="/whatsapp-flows"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
            >
              {t('back')}
            </Link>
          </>
        )}
      </div>
    );
  }

  const call = async (path: string, method: string, body?: object) => {
    const res = await fetch(`/api/whatsapp-flows/${id}${path}`, {
      method,
      ...(body && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error ?? t('error'));
    return json;
  };
  const run = async (what: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
    } finally {
      setBusy(null);
    }
  };
  const store = async () => {
    const at = current;
    await call('', 'PUT', { ...basics, screens: toScreens(screens) });
    setSaved(at);
  };
  const save = () =>
    void run('save', async () => {
      await store();
      toast.success(t('saved'));
    });
  const publish = () => {
    setChecked(true);
    if (formProblems(toScreens(screens)).length > 0) {
      setTab('questions');
      toast.error(t('fixFirst'));
      return;
    }
    if (!window.confirm(t('publishConfirm'))) return;
    void run('publish', async () => {
      if (dirty) await store();
      await call('/publish', 'POST');
      setForm({ ...form, status: 'published' });
      toast.success(t('published'));
    });
  };
  const retire = () => {
    if (!window.confirm(t('retireConfirm'))) return;
    void run('retire', async () => {
      await call('/retire', 'POST');
      setForm({ ...form, status: 'retired' });
      toast.success(t('retired'));
    });
  };
  const duplicate = () =>
    void run('duplicate', async () => {
      const json = await call('/duplicate', 'POST');
      toast.success(t('duplicated'));
      router.push(`/whatsapp-flows/${json.id}`);
    });
  const spin = (what: string) => busy === what && <Loader2 className="h-4 w-4 animate-spin" />;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-center gap-3">
        <Link
          href="/whatsapp-flows"
          aria-label={t('back')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }))}
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="min-w-0 truncate text-xl leading-8 font-semibold tracking-tight sm:text-2xl">{basics.name || form.name}</h1>
        <StatusChip status={form.status} />
        {canEdit && (
          <div className="ml-auto flex flex-wrap gap-2">
            {editable && (
              <>
                <Button
                  variant="outline"
                  onClick={save}
                  disabled={!dirty || !basics.name.trim() || busy !== null}
                >
                  {spin('save')}
                  {t('save')}
                </Button>
                <Button onClick={publish} disabled={!basics.name.trim() || busy !== null}>
                  {spin('publish') || <Rocket className="h-4 w-4" />}
                  {t('publish')}
                </Button>
              </>
            )}
            {form.status !== 'draft' && form.screens && (
              <Button variant="outline" onClick={duplicate} disabled={busy !== null}>
                {spin('duplicate') || <Copy className="h-4 w-4" />}
                {t('duplicateToEdit')}
              </Button>
            )}
            {form.status === 'published' && (
              <Button variant="ghost" onClick={retire} disabled={busy !== null}>
                {spin('retire')}
                {t('retire')}
              </Button>
            )}
          </div>
        )}
      </header>

      <p className="text-muted-foreground text-sm">
        {form.status === 'draft'
          ? t('draftHint')
          : usedBy.length > 0
            ? t('usedBy', { names: usedBy.join(', ') })
            : form.status === 'published'
              ? t('publishedHint')
              : t('retiredHint')}
      </p>

      <div role="tablist" className="bg-muted inline-flex rounded-lg p-1">
        {(['questions', 'responses'] as const).map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            onClick={() => setTab(x)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              tab === x ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground'
            )}
          >
            {t(`tabs.${x}`)}
          </button>
        ))}
      </div>

      {tab === 'responses' ? (
        <FormResponses formId={id} name={form.name} screens={form.screens} />
      ) : form.screens === null ? (
        <p className="border-border text-muted-foreground rounded-xl border border-dashed py-12 text-center text-sm">
          {t('externalHint')}
        </p>
      ) : (
        <div className="space-y-5">
          {editable && (
            <section className="border-border bg-card rounded-xl border p-4">
              <BasicFields
                {...basics}
                onChange={(patch) => setBasics((b) => ({ ...b, ...patch }))}
              />
            </section>
          )}
          <FormBuilder
            screens={screens}
            onChange={setScreens}
            disabled={!editable || busy !== null}
            showProblems={checked && editable}
          />
        </div>
      )}
    </div>
  );
}
