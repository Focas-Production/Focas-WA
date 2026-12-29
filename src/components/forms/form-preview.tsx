'use client';

import { CalendarDays, ChevronDown, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { FormField, FormScreen } from '@/lib/forms/definition';

/** Roughly how a screen looks in WhatsApp. */
export function FormPreview({
  screen,
  step,
  steps,
}: {
  screen: FormScreen;
  step: number;
  steps: number;
}) {
  const t = useTranslations('WhatsAppForms');
  return (
    <aside aria-label={t('preview')} className="mx-auto w-full max-w-xs lg:sticky lg:top-4">
      <p className="text-muted-foreground mb-2 text-center text-xs">{t('preview')}</p>
      <div className="border-border bg-background flex h-[34rem] flex-col overflow-hidden rounded-3xl border-4 shadow-sm">
        <div className="border-border flex items-center gap-3 border-b px-4 py-3">
          <X className="text-muted-foreground h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1 truncate text-center text-sm font-medium">
            {screen.title || t('screen')}
          </p>
          <span className="w-4" />
        </div>
        {steps > 1 && (
          <div className="bg-muted h-0.5">
            <div className="h-full bg-emerald-500" style={{ width: `${(step / steps) * 100}%` }} />
          </div>
        )}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm break-words">
          {screen.fields.length === 0 && (
            <p className="text-muted-foreground py-10 text-center text-xs">{t('previewEmpty')}</p>
          )}
          {screen.fields.map((f, i) => (
            <Field key={i} field={f} fallback={t(`fieldTypes.${f.type}`)} optional={t('optional')} />
          ))}
        </div>
        <div className="border-border border-t p-3">
          <div className="truncate rounded-full bg-emerald-600 px-4 py-2 text-center text-sm font-medium text-white">
            {screen.button || t(step === steps ? 'submitPlaceholder' : 'continuePlaceholder')}
          </div>
        </div>
      </div>
    </aside>
  );
}

function Field({
  field: f,
  fallback,
  optional,
}: {
  field: FormField;
  fallback: string;
  optional: string;
}) {
  const label = f.label || fallback;
  const hint = f.required ? '' : ` (${optional})`;
  if (f.type === 'heading') return <p className="text-base font-semibold">{label}</p>;
  if (f.type === 'note') return <p className="whitespace-pre-wrap">{label}</p>;
  if (f.type === 'consent') {
    return (
      <p className="flex gap-2">
        <span className="border-muted-foreground mt-0.5 h-4 w-4 shrink-0 rounded border" />
        <span className="min-w-0">{label + hint}</span>
      </p>
    );
  }
  if (f.type === 'radio' || f.type === 'checkbox') {
    return (
      <div>
        <p className="mb-2 font-medium">{label + hint}</p>
        <ul className="space-y-2">
          {(f.options?.length ? f.options : ['…']).map((o, i) => (
            <li key={i} className="flex items-center justify-between gap-2">
              <span className="min-w-0">{o}</span>
              <span
                className={`border-muted-foreground h-4 w-4 shrink-0 border ${f.type === 'radio' ? 'rounded-full' : 'rounded'}`}
              />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div>
      <div
        className={`border-border text-muted-foreground flex justify-between gap-2 rounded-lg border px-3 py-2 ${f.type === 'paragraph' ? 'min-h-20' : ''}`}
      >
        <span className="min-w-0">{label + hint}</span>
        {f.type === 'dropdown' && <ChevronDown className="h-4 w-4 shrink-0" />}
        {f.type === 'date' && <CalendarDays className="h-4 w-4 shrink-0" />}
      </div>
      {f.help && <p className="text-muted-foreground mt-1 px-3 text-xs">{f.help}</p>}
    </div>
  );
}
