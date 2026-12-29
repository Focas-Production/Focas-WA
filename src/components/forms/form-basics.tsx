'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';

import { Input } from '@/components/ui/input';
import {
  FORM_CATEGORIES,
  FORM_NAME_MAX,
  type FormCategory,
  type FormStatus,
} from '@/lib/forms/definition';
import { cn } from '@/lib/utils';

export const FORM_SELECT =
  'w-full min-w-0 rounded-md border border-border bg-muted px-2 py-1.5 text-sm focus:border-primary focus:outline-none disabled:opacity-60';

export function StatusChip({ status }: { status: FormStatus }) {
  const t = useTranslations('WhatsAppForms.status');
  return (
    <span
      className={cn(
        'inline-block shrink-0 rounded-full px-2 py-0.5 text-xs',
        status === 'published'
          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
          : status === 'draft'
            ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            : 'bg-muted text-muted-foreground'
      )}
    >
      {t(status)}
    </span>
  );
}

export function BasicFields({
  name,
  category,
  disabled,
  onChange,
}: {
  name: string;
  category: FormCategory;
  disabled?: boolean;
  onChange: (patch: { name?: string; category?: FormCategory }) => void;
}) {
  const t = useTranslations('WhatsAppForms');
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <label htmlFor={`${id}-n`} className="text-muted-foreground mb-1 block text-xs">
          {t('name')}
        </label>
        <Input
          id={`${id}-n`}
          value={name}
          disabled={disabled}
          maxLength={FORM_NAME_MAX}
          placeholder={t('namePlaceholder')}
          onChange={(e) => onChange({ name: e.target.value })}
          className="bg-muted"
        />
      </div>
      <div>
        <label htmlFor={`${id}-c`} className="text-muted-foreground mb-1 block text-xs">
          {t('category')}
        </label>
        <select
          id={`${id}-c`}
          value={category}
          disabled={disabled}
          onChange={(e) => onChange({ category: e.target.value as FormCategory })}
          className={FORM_SELECT}
        >
          {FORM_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`categories.${c}`)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
