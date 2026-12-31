'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Check, Loader2, Zap } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { AgentKnowledge } from '@/components/agents/agent-knowledge';
import { AiPlayground } from '@/components/agents/ai-playground';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useCan } from '@/hooks/use-can';
import {
  AGENT_DESCRIPTION_MAX,
  AGENT_INSTRUCTIONS_MAX,
  AGENT_LANGUAGES,
  AGENT_NAME_MAX,
  languageName,
  type AiAgent,
} from '@/lib/ai/agents';
import { cn } from '@/lib/utils';

type Details = Pick<AiAgent, 'name' | 'language'> & {
  description: string;
  instructions: string;
};
const BLANK: Details = {
  name: '',
  description: '',
  language: 'auto',
  instructions: '',
};
const toDetails = (a: AiAgent): Details => ({
  name: a.name,
  description: a.description ?? '',
  language: a.language,
  instructions: a.instructions ?? '',
});

/** Create or edit one agent: 1. details, 2. knowledge, with a test chat. */
export function AgentEditor({ id }: { id: string | null }) {
  const t = useTranslations('AiAgents.editor');
  const locale = useLocale();
  const router = useRouter();
  const canEdit = useCan('edit-settings');
  const [agent, setAgent] = useState<AiAgent | null>(null);
  const [startedBy, setStartedBy] = useState<string[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>(
    id ? 'loading' : 'ready'
  );
  const [aiReady, setAiReady] = useState(true);
  const [step, setStep] = useState<1 | 2>(1);
  const [form, setForm] = useState<Details>(BLANK);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/ai/config', { cache: 'no-store' });
        const json = await res.json();
        if (!cancelled && res.ok) {
          setAiReady(Boolean(json.configured && json.is_active));
        }
      } catch {
        // Only a hint depends on it.
      }
    })();
    if (id) {
      void (async () => {
        try {
          const res = await fetch(`/api/ai/agents/${id}`, { cache: 'no-store' });
          if (cancelled) return;
          if (res.status === 404) return setStatus('missing');
          if (!res.ok) return setStatus('failed');
          const json = (await res.json()) as {
            agent: AiAgent;
            started_by: string[];
          };
          if (cancelled) return;
          setAgent(json.agent);
          setForm(toDetails(json.agent));
          setStartedBy(json.started_by);
          setStatus('ready');
          // Arriving from "create": carry on with the second step.
          if (new URLSearchParams(window.location.search).get('step') === '2') {
            setStep(2);
          }
        } catch {
          if (!cancelled) setStatus('failed');
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [id]);

  const dirty =
    JSON.stringify(form) !== JSON.stringify(agent ? toDetails(agent) : BLANK);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const request = async (body: object): Promise<AiAgent | null> => {
    setSaving(true);
    try {
      const res = await fetch(agent ? `/api/ai/agents/${agent.id}` : '/api/ai/agents', {
        method: agent ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error ?? t('saveError'));
        return null;
      }
      setAgent(json.agent);
      return json.agent;
    } catch {
      toast.error(t('saveError'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const save = async (andContinue: boolean) => {
    if (saving) return;
    if (canEdit && dirty) {
      const saved = await request(form);
      if (!saved) return;
      setForm(toDetails(saved));
      toast.success(t('saved'));
      if (!agent) {
        router.replace(`/agents/${saved.id}?step=2`);
        return;
      }
    }
    if (andContinue) setStep(2);
  };

  const toggle = async (is_active: boolean) => {
    if (await request({ is_active })) {
      toast.success(t(is_active ? 'nowOn' : 'nowOff'));
    }
  };

  if (status !== 'ready') {
    return (
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        {status === 'loading' ? (
          <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
        ) : (
          <>
            <p className="text-muted-foreground text-sm">
              {t(status === 'missing' ? 'missing' : 'loadError')}
            </p>
            <Link
              href="/agents"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
            >
              {t('back')}
            </Link>
          </>
        )}
      </div>
    );
  }

  const set = (patch: Partial<Details>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-center gap-3">
        <Link
          href="/agents"
          aria-label={t('back')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }))}
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-xl leading-8 font-semibold tracking-tight sm:text-2xl">
          {agent?.name ?? t('newTitle')}
        </h1>
        {agent && (
          <label className="flex items-center gap-2 text-sm">
            {t(agent.is_active ? 'on' : 'off')}
            <Switch
              checked={agent.is_active}
              disabled={!canEdit || saving}
              onCheckedChange={(on) => void toggle(on)}
              aria-label={t('switchLabel')}
            />
          </label>
        )}
      </header>

      {!aiReady && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
          {t('aiNotReady')}{' '}
          <Link href="/agents?tab=setup" className="font-medium underline">
            {t('openSetup')}
          </Link>
        </p>
      )}

      <ol className="flex flex-wrap gap-2">
        {([1, 2] as const).map((n) => (
          <li key={n}>
            <button
              type="button"
              disabled={n === 2 && !agent}
              aria-current={step === n ? 'step' : undefined}
              onClick={() => setStep(n)}
              className={cn(
                'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors disabled:opacity-50',
                step === n
                  ? 'border-primary bg-primary-soft text-foreground'
                  : 'border-border text-muted-foreground enabled:hover:text-foreground'
              )}
            >
              <span
                className={cn(
                  'flex h-5 w-5 items-center justify-center rounded-full text-xs font-medium',
                  step === n ? 'bg-primary text-primary-foreground' : 'bg-muted'
                )}
              >
                {n === 1 && step === 2 ? <Check className="h-3 w-3" /> : n}
              </span>
              {t(n === 1 ? 'stepDetails' : 'stepKnowledge')}
            </button>
          </li>
        ))}
      </ol>

      <div className={cn('grid gap-5', agent && 'lg:grid-cols-[minmax(0,1fr)_380px]')}>
        <div className="min-w-0 space-y-5">
          <section className="border-border bg-card rounded-xl border p-4 sm:p-6">
            {step === 1 ? (
              <form
                className="space-y-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(true);
                }}
              >
                <fieldset disabled={!canEdit} className="space-y-5">
                  <div className="space-y-2">
                    <Label htmlFor="agent-name">{t('name')}</Label>
                    <Input
                      id="agent-name"
                      required
                      value={form.name}
                      onChange={(e) => set({ name: e.target.value })}
                      maxLength={AGENT_NAME_MAX}
                      placeholder={t('namePlaceholder')}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="agent-description">{t('description')}</Label>
                    <Textarea
                      id="agent-description"
                      value={form.description}
                      onChange={(e) => set({ description: e.target.value })}
                      maxLength={AGENT_DESCRIPTION_MAX}
                      rows={2}
                      placeholder={t('descriptionPlaceholder')}
                    />
                    <p className="text-muted-foreground flex justify-between gap-3 text-xs">
                      <span>{t('descriptionHint')}</span>
                      <span className="tabular-nums">
                        {form.description.length}/{AGENT_DESCRIPTION_MAX}
                      </span>
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="agent-language">{t('language')}</Label>
                    <select
                      id="agent-language"
                      value={form.language}
                      onChange={(e) => set({ language: e.target.value })}
                      className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-9 w-full rounded-lg border bg-transparent px-2.5 text-sm outline-none focus-visible:ring-3 disabled:opacity-50 sm:w-72"
                    >
                      {AGENT_LANGUAGES.map((code) => (
                        <option key={code} value={code} className="bg-popover">
                          {code === 'auto'
                            ? t('languageAuto')
                            : languageName(code, locale)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="agent-instructions">
                      {t('instructions')}
                    </Label>
                    <Textarea
                      id="agent-instructions"
                      value={form.instructions}
                      onChange={(e) => set({ instructions: e.target.value })}
                      maxLength={AGENT_INSTRUCTIONS_MAX}
                      rows={6}
                      placeholder={t('instructionsPlaceholder')}
                      className="max-h-96"
                    />
                    <p className="text-muted-foreground text-xs">
                      {t('instructionsHint')}
                    </p>
                  </div>
                </fieldset>
                <div className="flex justify-end gap-2">
                  {agent && canEdit && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!dirty || !form.name.trim() || saving}
                      onClick={() => void save(false)}
                    >
                      {t('save')}
                    </Button>
                  )}
                  <Button
                    type="submit"
                    disabled={!form.name.trim() || saving || (!agent && !canEdit)}
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                    {t('continue')}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </form>
            ) : (
              agent && <AgentKnowledge agentId={agent.id} canEdit={canEdit} />
            )}
          </section>

          {agent && (
            <section className="border-border bg-card rounded-xl border p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-60">
                  <h2 className="flex items-center gap-2 text-sm font-medium">
                    <Zap className="text-primary h-4 w-4" />
                    {t('startsTitle')}
                  </h2>
                  <p className="text-muted-foreground mt-1 text-sm break-words">
                    {startedBy.length > 0
                      ? t('startedBy', { names: startedBy.join(', ') })
                      : t('notStarted')}
                  </p>
                </div>
                <Link
                  href="/automations"
                  className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
                >
                  {t('manageRules')}
                </Link>
              </div>
            </section>
          )}
        </div>

        {agent && (
          <aside className="min-w-0 lg:sticky lg:top-4 lg:self-start">
            <AiPlayground agentId={agent.id} />
          </aside>
        )}
      </div>
    </div>
  );
}
