'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Clock,
  Loader2,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { TemplateFields } from '@/components/automations/template-fields';
import { MaterialSelect } from '@/components/reply-materials/material-select';
import { SequenceContacts } from '@/components/sequences/sequence-contacts';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useCan } from '@/hooks/use-can';
import {
  browserTimeZone,
  timeZoneOptions,
} from '@/lib/automations/time-zones';
import {
  beyondReplyWindow,
  MAX_DELAY_MINUTES,
  MAX_SEQUENCE_STEPS,
  SEQUENCE_NAME_MAX,
  SEQUENCE_STEP_TYPES,
  stepProblem,
  type SequenceInput,
  type SequenceStep,
  type SequenceStepType,
} from '@/lib/sequences/validate';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import type { MessageTemplate, ReplyMaterial } from '@/types';

const FIELD =
  'rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60';
const UNITS = { minutes: 1, hours: 60, days: 1440 } as const;
type Unit = keyof typeof UNITS;

/** A step while editing: the unit is a way of typing, not something stored. */
type Draft = Omit<SequenceStep, 'delay_minutes'> & {
  key: string;
  amount: string;
  unit: Unit;
};
type Fields = Omit<SequenceInput, 'steps' | 'is_active'>;
interface StepStats {
  step_id: string;
  sent: number;
  skipped: number;
  failed: number;
}

const BLANK_CONFIG: Record<SequenceStepType, Record<string, unknown>> = {
  send_template: { template_name: '', language: 'en_US', variables: {} },
  send_message: { text: '' },
  send_material: { material_id: '' },
};

function toDraft(step: SequenceStep): Draft {
  const { delay_minutes: m, ...rest } = step;
  const unit: Unit =
    m > 0 && m % 1440 === 0 ? 'days' : m > 0 && m % 60 === 0 ? 'hours' : 'minutes';
  return {
    ...rest,
    key: step.id ?? crypto.randomUUID(),
    amount: String(m / UNITS[unit]),
    unit,
  };
}
/** NaN when the amount isn't a whole number the server would accept. */
const minutesOf = (d: Draft) => {
  const total = /^\d+$/.test(d.amount) ? Number(d.amount) * UNITS[d.unit] : NaN;
  return total <= MAX_DELAY_MINUTES ? total : NaN;
};
const toSteps = (drafts: Draft[]): SequenceStep[] =>
  drafts.map((d) => ({
    ...(d.id && { id: d.id }),
    delay_minutes: minutesOf(d),
    step_type: d.step_type,
    step_config: d.step_config,
  }));

/** For comparing: the database returns the keys of a config in its own order. */
const snapshot = (value: unknown) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );

export function SequenceEditor({ id }: { id: string }) {
  const t = useTranslations('Sequences.editor');
  const canEdit = useCan('send-messages');
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [tab, setTab] = useState<'messages' | 'contacts'>('messages');
  const [fields, setFields] = useState<Fields | null>(null);
  const [active, setActive] = useState(false);
  const [steps, setSteps] = useState<Draft[]>([]);
  const [saved, setSaved] = useState('');
  const [stats, setStats] = useState<Map<string, StepStats>>(new Map());
  const [startedBy, setStartedBy] = useState<string[]>([]);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [materials, setMaterials] = useState<ReplyMaterial[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/sequences/${id}`, { cache: 'no-store' });
        if (cancelled) return;
        if (!res.ok) return setStatus(res.status === 404 ? 'missing' : 'failed');
        const json = await res.json();
        if (cancelled) return;
        const s = json.sequence;
        const loaded: Fields = {
          name: s.name,
          stop_on_reply: s.stop_on_reply,
          send_from: s.send_from?.slice(0, 5) ?? null,
          send_to: s.send_to?.slice(0, 5) ?? null,
          timezone: s.timezone,
        };
        setFields(loaded);
        setActive(s.is_active);
        setSteps(s.steps.map(toDraft));
        setSaved(snapshot([loaded, s.steps]));
        setStats(new Map(json.stats.map((x: StepStats) => [x.step_id, x])));
        setStartedBy(json.started_by);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('failed');
      }
    })();
    void createClient()
      .from('message_templates')
      .select('*')
      .eq('status', 'APPROVED')
      .order('name')
      .then(({ data }) => {
        if (!cancelled) setTemplates((data as MessageTemplate[] | null) ?? []);
      });
    void fetch('/api/reply-materials', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { materials: [] }))
      .then((json) => !cancelled && setMaterials(json.materials))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id]);

  const dirty = status === 'ready' && snapshot([fields, toSteps(steps)]) !== saved;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (status !== 'ready' || !fields) {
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
              href="/sequences"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
            >
              {t('back')}
            </Link>
          </>
        )}
      </div>
    );
  }

  const save = async (is_active: boolean) => {
    if (saving) return;
    const badWait = steps.findIndex((s) => Number.isNaN(minutesOf(s)));
    if (badWait !== -1) {
      toast.error(t('badWait', { n: badWait + 1 }));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/sequences/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, is_active, steps: toSteps(steps) }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('saveError'));
      const name = fields.name.trim();
      setFields({ ...fields, name });
      // Take over the ids, so the next save changes these steps
      // instead of replacing them.
      setSteps((now) =>
        now.map((d, i) => ({ ...d, id: json.steps[i]?.id ?? d.id }))
      );
      setSaved(snapshot([{ ...fields, name }, json.steps]));
      toast.success(
        t(is_active === active ? 'saved' : is_active ? 'nowOn' : 'nowOff')
      );
      setActive(is_active);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveError'));
    } finally {
      setSaving(false);
    }
  };

  const set = (patch: Partial<Fields>) => setFields({ ...fields, ...patch });
  const change = (key: string, patch: Partial<Draft>) =>
    setSteps((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const move = (from: number, by: 1 | -1) =>
    setSteps((all) => {
      const next = [...all];
      [next[from], next[from + by]] = [next[from + by], next[from]];
      return next;
    });
  const late = beyondReplyWindow(
    steps.map((s) => ({ step_type: s.step_type, delay_minutes: minutesOf(s) || 0 }))
  );
  const hours = fields.send_from !== null;

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <Link
          href="/sequences"
          aria-label={t('back')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }))}
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <Input
          value={fields.name}
          disabled={!canEdit}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={SEQUENCE_NAME_MAX}
          aria-label={t('name')}
          className="min-w-0 flex-1 basis-48 border-transparent bg-transparent text-lg font-semibold"
        />
        <label className="flex items-center gap-2 text-sm">
          {t(active ? 'on' : 'off')}
          <Switch
            checked={active}
            disabled={!canEdit || saving}
            onCheckedChange={(on) => void save(on)}
            aria-label={t('switchLabel')}
          />
        </label>
        {canEdit && (
          <Button
            onClick={() => void save(active)}
            disabled={!dirty || saving || !fields.name.trim()}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        )}
      </header>

      <p className="text-muted-foreground text-sm">
        {startedBy.length > 0
          ? t('startedBy', { names: startedBy.join(', ') })
          : t('notStarted')}{' '}
        <Link href="/automations" className="text-primary hover:underline">
          {t('manageRules')}
        </Link>
      </p>

      <div
        role="tablist"
        className="border-border bg-muted inline-flex rounded-lg border p-0.5"
      >
        {(['messages', 'contacts'] as const).map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            onClick={() => setTab(x)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              tab === x
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {t(`tabs.${x}`)}
          </button>
        ))}
      </div>

      {tab === 'contacts' ? (
        <SequenceContacts sequenceId={id} active={active} canEdit={canEdit} />
      ) : (
        <fieldset disabled={!canEdit} className="min-w-0 space-y-5">
          <section className="border-border bg-card space-y-4 rounded-xl border p-4 sm:p-5">
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-sm font-medium">
                  {t('stopOnReply')}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t('stopOnReplyHint')}
                </span>
              </span>
              <Switch
                checked={fields.stop_on_reply}
                disabled={!canEdit}
                onCheckedChange={(on) => set({ stop_on_reply: on })}
                aria-label={t('stopOnReply')}
              />
            </label>
            <div className="border-border border-t pt-4">
              <label className="flex items-start justify-between gap-4">
                <span>
                  <span className="block text-sm font-medium">{t('hours')}</span>
                  <span className="text-muted-foreground text-xs">
                    {t('hoursHint')}
                  </span>
                </span>
                <Switch
                  checked={hours}
                  disabled={!canEdit}
                  onCheckedChange={(on) =>
                    set(
                      on
                        ? {
                            send_from: '09:00',
                            send_to: '20:00',
                            timezone: browserTimeZone() ?? 'UTC',
                          }
                        : { send_from: null, send_to: null, timezone: null }
                    )
                  }
                  aria-label={t('hours')}
                />
              </label>
              {hours && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <input
                    type="time"
                    value={fields.send_from ?? ''}
                    onChange={(e) => set({ send_from: e.target.value })}
                    aria-label={t('from')}
                    className={FIELD}
                  />
                  <span className="text-muted-foreground">–</span>
                  <input
                    type="time"
                    value={fields.send_to ?? ''}
                    onChange={(e) => set({ send_to: e.target.value })}
                    aria-label={t('to')}
                    className={FIELD}
                  />
                  <select
                    value={fields.timezone ?? ''}
                    onChange={(e) => set({ timezone: e.target.value })}
                    aria-label={t('timezone')}
                    className={cn(FIELD, 'max-w-full min-w-0')}
                  >
                    {timeZoneOptions(fields.timezone ?? '').map((z) => (
                      <option key={z}>{z}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </section>

          <ol className="space-y-3">
            {steps.map((step, i) => {
              const numbers = step.id ? stats.get(step.id) : undefined;
              const problem = stepProblem(step);
              return (
                <li key={step.key} className="space-y-3">
                  <div className="text-muted-foreground flex flex-wrap items-center gap-2 pl-1 text-sm">
                    <Clock className="h-4 w-4" />
                    {t(i === 0 ? 'waitFirst' : 'waitNext')}
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={step.amount}
                      onChange={(e) => change(step.key, { amount: e.target.value })}
                      aria-label={t('waitAmount', { n: i + 1 })}
                      aria-invalid={Number.isNaN(minutesOf(step))}
                      className={cn(FIELD, 'w-20 aria-invalid:border-destructive')}
                    />
                    <select
                      value={step.unit}
                      onChange={(e) =>
                        change(step.key, { unit: e.target.value as Unit })
                      }
                      aria-label={t('waitUnit', { n: i + 1 })}
                      className={FIELD}
                    >
                      {(Object.keys(UNITS) as Unit[]).map((u) => (
                        <option key={u} value={u}>
                          {t(`units.${u}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <article className="border-border bg-card rounded-xl border p-4 sm:p-5">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <span className="bg-primary-soft text-primary flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold">
                        {i + 1}
                      </span>
                      <select
                        value={step.step_type}
                        onChange={(e) => {
                          const step_type = e.target.value as SequenceStepType;
                          change(step.key, {
                            step_type,
                            step_config: BLANK_CONFIG[step_type],
                          });
                        }}
                        aria-label={t('kind', { n: i + 1 })}
                        className={cn(FIELD, 'font-medium')}
                      >
                        {SEQUENCE_STEP_TYPES.map((k) => (
                          <option key={k} value={k}>
                            {t(`kinds.${k}`)}
                          </option>
                        ))}
                      </select>
                      {numbers && (
                        <span className="text-muted-foreground text-xs">
                          {t('stepNumbers', {
                            sent: numbers.sent,
                            skipped: numbers.skipped,
                            failed: numbers.failed,
                          })}
                        </span>
                      )}
                      <span className="ml-auto flex">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={i === 0}
                          onClick={() => move(i, -1)}
                          aria-label={t('moveUp', { n: i + 1 })}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={i === steps.length - 1}
                          onClick={() => move(i, 1)}
                          aria-label={t('moveDown', { n: i + 1 })}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() =>
                            setSteps((all) => all.filter((s) => s.key !== step.key))
                          }
                          aria-label={t('remove', { n: i + 1 })}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </div>
                    {step.step_type === 'send_template' ? (
                      <TemplateFields
                        templates={templates}
                        value={{
                          template_name: String(step.step_config.template_name ?? ''),
                          language: String(step.step_config.language ?? ''),
                          variables: step.step_config.variables as Record<string, string>,
                        }}
                        onChange={(v) => change(step.key, { step_config: { ...v } })}
                      />
                    ) : step.step_type === 'send_message' ? (
                      <>
                        <Textarea
                          value={String(step.step_config.text ?? '')}
                          onChange={(e) =>
                            change(step.key, { step_config: { text: e.target.value } })
                          }
                          rows={4}
                          maxLength={4096}
                          placeholder={t('messagePlaceholder')}
                          aria-label={t('messageLabel', { n: i + 1 })}
                          className="bg-muted"
                        />
                        <p className="text-muted-foreground mt-1 text-[11px]">
                          {t('nameHint', { example: '{{contact.name}}' })}
                        </p>
                      </>
                    ) : (
                      <MaterialSelect
                        value={String(step.step_config.material_id ?? '')}
                        materials={materials}
                        disabled={!canEdit}
                        onChange={(material_id) =>
                          change(step.key, { step_config: { material_id } })
                        }
                        onCreated={(m) => setMaterials((all) => [m, ...all])}
                      />
                    )}
                    {late[i] && (
                      <p className="mt-3 flex gap-2 text-xs text-amber-600 dark:text-amber-400">
                        <TriangleAlert className="h-4 w-4 shrink-0" />
                        {t('lateWarning')}
                      </p>
                    )}
                    {active && problem && (
                      <p className="text-destructive mt-3 text-xs">{problem}</p>
                    )}
                  </article>
                </li>
              );
            })}
          </ol>
          {steps.length === 0 && (
            <p className="border-border text-muted-foreground rounded-xl border border-dashed py-10 text-center text-sm">
              {t('noSteps')}
            </p>
          )}
          {canEdit && steps.length < MAX_SEQUENCE_STEPS && (
            <Button
              type="button"
              variant="outline"
              className="w-full border-dashed"
              onClick={() =>
                setSteps((all) => [
                  ...all,
                  {
                    key: crypto.randomUUID(),
                    amount: all.length === 0 ? '0' : '1',
                    unit: all.length === 0 ? 'minutes' : 'days',
                    step_type: 'send_template',
                    step_config: BLANK_CONFIG.send_template,
                  },
                ])
              }
            >
              <Plus className="h-4 w-4" />
              {t('addStep')}
            </Button>
          )}
        </fieldset>
      )}
    </div>
  );
}
