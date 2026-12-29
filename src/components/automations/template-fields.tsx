'use client';

import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Input } from '@/components/ui/input';
import {
  templateValueKeys,
  templateValueLabel,
} from '@/lib/whatsapp/template-fields';
import type { MessageTemplate } from '@/types';

export interface TemplateChoice {
  template_name: string;
  language: string;
  variables?: Record<string, string>;
}

const FIELD =
  'w-full min-w-0 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none';

/** Pick an approved template and fill in every value it needs. */
export function TemplateFields({
  value,
  templates,
  onChange,
}: {
  value: TemplateChoice;
  templates: MessageTemplate[];
  onChange: (value: TemplateChoice) => void;
}) {
  const t = useTranslations('TemplateFields');
  const idOf = (name: string, language?: string) =>
    `${name}::${language || 'en_US'}`;
  const current = value.template_name
    ? idOf(value.template_name, value.language)
    : '';
  const picked = templates.find((x) => idOf(x.name, x.language) === current);
  const values = value.variables ?? {};
  // A template that isn't in the list keeps the values it was saved with.
  const keys = picked ? templateValueKeys(picked) : Object.keys(values);

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-muted-foreground mb-1 block text-xs font-medium">
          {t('template')}
        </span>
        <select
          aria-label={t('template')}
          value={current}
          onChange={(e) => {
            const next = templates.find(
              (x) => idOf(x.name, x.language) === e.target.value
            );
            onChange({
              template_name: next?.name ?? '',
              language: next?.language || 'en_US',
              variables: Object.fromEntries(
                (next ? templateValueKeys(next) : []).map((k) => [
                  k,
                  values[k] ?? '',
                ])
              ),
            });
          }}
          className={FIELD}
        >
          <option value="">{t('choose')}</option>
          {templates.map((x) => (
            <option key={x.id} value={idOf(x.name, x.language)}>
              {x.name} ({x.language || 'en_US'})
            </option>
          ))}
          {current && !picked && (
            <option value={current}>
              {t('notApproved', { name: value.template_name })}
            </option>
          )}
        </select>
      </label>
      {templates.length === 0 && (
        <p className="text-xs text-amber-600 dark:text-amber-400">{t('none')}</p>
      )}
      {picked && (
        <div className="border-border bg-muted/40 max-h-60 overflow-y-auto rounded-lg border p-3 text-[13px] break-words whitespace-pre-wrap">
          {picked.header_type === 'text' && picked.header_content && (
            <p className="mb-1 font-semibold">{picked.header_content}</p>
          )}
          {picked.header_type && picked.header_type !== 'text' && (
            <p className="text-muted-foreground mb-1 flex items-center gap-1 text-xs">
              <FileText className="h-3.5 w-3.5" />
              {t(`media.${picked.header_type}`)}
            </p>
          )}
          {picked.body_text}
          {picked.footer_text && (
            <p className="text-muted-foreground mt-1 text-xs">
              {picked.footer_text}
            </p>
          )}
          {!!picked.buttons?.length && (
            <p className="text-primary mt-2 text-xs">
              {picked.buttons.map((b) => b.text).join(' · ')}
            </p>
          )}
        </div>
      )}
      {keys.map((key) => (
        <label key={key} className="block">
          <span className="text-muted-foreground mb-1 block text-xs font-medium">
            {key.startsWith('button.')
              ? t('buttonValue', { name: templateValueLabel(picked, key) })
              : t('value', { name: templateValueLabel(picked, key) })}
          </span>
          <Input
            value={values[key] ?? ''}
            onChange={(e) =>
              onChange({
                ...value,
                variables: {
                  // Only what this template uses.
                  ...Object.fromEntries(keys.map((k) => [k, values[k] ?? ''])),
                  [key]: e.target.value,
                },
              })
            }
            className="bg-muted"
          />
        </label>
      ))}
      {keys.length > 0 && (
        <p className="text-muted-foreground text-[11px]">
          {t('hint', { example: '{{contact.name}}' })}
        </p>
      )}
    </div>
  );
}
