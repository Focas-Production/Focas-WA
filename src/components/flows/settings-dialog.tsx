'use client';

/** Fallback message and chatbot timer. */

import { useState } from 'react';
import { Settings2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { FlowFallbackPolicy } from '@/lib/flows/types';
import { useFlowEditor } from './flow-editor-state';
import { Choice } from './forms/action-forms';

/** Longest a chatbot may wait for a reply. */
const MAX_HOURS = 30 * 24;

export function ChatbotSettings() {
  const t = useTranslations('Flows.settings');
  const { state, setState } = useFlowEditor();
  const [draft, setDraft] = useState<FlowFallbackPolicy | null>(null);
  const [unit, setUnit] = useState<'minutes' | 'hours'>('hours');
  const [amount, setAmount] = useState('');

  const open = () => {
    const policy = state.fallback_policy;
    const minutes = Math.round(policy.on_timeout_hours * 60);
    const inHours = minutes % 60 === 0;
    setUnit(inHours ? 'hours' : 'minutes');
    setAmount(String(inHours ? minutes / 60 : minutes));
    setDraft(policy);
  };
  const set = (patch: Partial<FlowFallbackPolicy>) =>
    setDraft((d) => d && { ...d, ...patch });

  const hours = Number(amount) / (unit === 'minutes' ? 60 : 1);
  const timerOk =
    Number.isInteger(Number(amount)) && hours >= 1 / 60 && hours <= MAX_HOURS;
  const triesOk =
    draft !== null &&
    Number.isInteger(draft.max_reprompts) &&
    draft.max_reprompts >= 0 &&
    draft.max_reprompts <= 10;

  const apply = () => {
    if (!draft || !timerOk || !triesOk) return;
    setState((s) => ({
      ...s,
      fallback_policy: { ...draft, on_timeout_hours: hours },
    }));
    setDraft(null);
  };

  return (
    <>
      <Button variant="ghost" size="sm" onClick={open}>
        <Settings2 className="h-3.5 w-3.5" />
        {t('button')}
      </Button>
      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="bg-popover text-popover-foreground max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t('description')}
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="flex flex-col gap-5">
              <section className="flex flex-col gap-3">
                <h3 className="text-sm font-semibold">{t('fallbackTitle')}</h3>
                <Choice
                  label={t('onUnknown')}
                  value={draft.on_unknown_reply}
                  options={(['reprompt', 'handoff', 'ignore'] as const).map(
                    (v) => ({ value: v, label: t(`unknown.${v}`) })
                  )}
                  onChange={(v) =>
                    set({
                      on_unknown_reply:
                        v as FlowFallbackPolicy['on_unknown_reply'],
                    })
                  }
                />
                {draft.on_unknown_reply === 'reprompt' && (
                  <>
                    <Field label={t('fallbackMessage')}>
                      <Textarea
                        rows={2}
                        maxLength={1000}
                        aria-label={t('fallbackMessage')}
                        value={draft.fallback_message ?? ''}
                        placeholder={t('fallbackPlaceholder')}
                        onChange={(e) =>
                          set({ fallback_message: e.target.value })
                        }
                        className="bg-muted"
                      />
                    </Field>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field
                        label={t('tries')}
                        error={triesOk ? undefined : t('triesError')}
                      >
                        <Input
                          type="number"
                          min={0}
                          max={10}
                          aria-label={t('tries')}
                          value={
                            Number.isNaN(draft.max_reprompts)
                              ? ''
                              : draft.max_reprompts
                          }
                          onChange={(e) =>
                            set({ max_reprompts: e.target.valueAsNumber })
                          }
                          className="bg-muted"
                        />
                      </Field>
                      <Choice
                        label={t('afterTries')}
                        value={draft.on_exhaust}
                        options={(['handoff', 'end'] as const).map((v) => ({
                          value: v,
                          label: t(`exhaust.${v}`),
                        }))}
                        onChange={(v) =>
                          set({
                            on_exhaust: v as FlowFallbackPolicy['on_exhaust'],
                          })
                        }
                      />
                    </div>
                  </>
                )}
              </section>

              <section className="border-border flex flex-col gap-3 border-t pt-4">
                <h3 className="text-sm font-semibold">{t('timerTitle')}</h3>
                <div className="grid grid-cols-2 gap-3">
                  <Field
                    label={t('timerAmount')}
                    error={timerOk ? undefined : t('timerError')}
                  >
                    <Input
                      type="number"
                      min={1}
                      aria-label={t('timerAmount')}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="bg-muted"
                    />
                  </Field>
                  <Choice
                    label={t('timerUnit')}
                    value={unit}
                    options={(['minutes', 'hours'] as const).map((u) => ({
                      value: u,
                      label: t(`units.${u}`),
                    }))}
                    onChange={(v) => setUnit(v as 'minutes' | 'hours')}
                  />
                </div>
                <Field label={t('timerMessage')}>
                  <Textarea
                    rows={2}
                    maxLength={1000}
                    aria-label={t('timerMessage')}
                    value={draft.timeout_message ?? ''}
                    placeholder={t('timerPlaceholder')}
                    onChange={(e) => set({ timeout_message: e.target.value })}
                    className="bg-muted"
                  />
                </Field>
                {hours >= 24 && !!draft.timeout_message?.trim() && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">
                    {t('timerTooLong')}
                  </p>
                )}
              </section>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t('cancel')}
            </Button>
            <Button onClick={apply} disabled={!timerOk || !triesOk}>
              {t('apply')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <span className="text-muted-foreground mb-1 block text-xs">{label}</span>
      {children}
      {error && <p className="mt-1 text-[11px] text-red-500">{error}</p>}
    </div>
  );
}
