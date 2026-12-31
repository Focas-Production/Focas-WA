'use client';

/** The Webhook step: where to send, what to send (picked from lists, no
 *  JSON needed), and what to keep from the answer. */

import { useId, useRef, type ReactNode } from 'react';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { WebhookField } from '@/lib/flows/types';
import {
  webhookBodyMode,
  webhookFields,
  webhookFieldsToJson,
  type WebhookBodyMode,
} from '@/lib/flows/webhook-body';
import { useStepOptions } from '../step-options';
import { Choice, PairRows, TextRow } from './fields';
import { useValueGroups, type ValueOption } from './use-values';

const OWN_TEXT = '__own_text__';
const STARTER_FIELDS: WebhookField[] = [
  { name: 'name', value: '{{contact.name}}' },
  { name: 'phone', value: '{{contact.phone}}' },
];

export function WebhookFields({
  cfg,
  onUpdateConfig,
}: {
  cfg: Record<string, unknown>;
  onUpdateConfig: (patch: Record<string, unknown>) => void;
}) {
  const t = useTranslations('Flows.builder.form');
  // The list view can have several webhook steps open at once.
  const radioName = useId();
  const isGet = cfg.method === 'GET';
  const body = typeof cfg.body === 'string' ? cfg.body : '';
  const mode = webhookBodyMode(cfg);
  const fields = webhookFields(cfg.fields);
  const headers = (cfg.headers as Record<string, string>[]) ?? [];
  const save = (cfg.save as Record<string, string>[]) ?? [];

  const changeMode = (next: WebhookBodyMode) =>
    onUpdateConfig({
      body_mode: next,
      ...(next === 'fields' &&
        fields.length === 0 && { fields: STARTER_FIELDS }),
      // Start from what was picked rather than from a blank box.
      ...(next === 'json' &&
        !body.trim() &&
        fields.length > 0 && {
          body: webhookFieldsToJson(fields),
        }),
    });

  return (
    <>
      <Section title={t('webhookWhere')}>
        <TextRow
          label={t('webhookUrl')}
          value={(cfg.url as string) ?? ''}
          placeholder="https://example.com/webhook"
          onChange={(v) => onUpdateConfig({ url: v })}
        />
        <Choice
          label={t('webhookMethod')}
          value={isGet ? 'GET' : 'POST'}
          options={['POST', 'GET'].map((m) => ({
            value: m,
            label: t(`webhookMethods.${m}`),
          }))}
          hint={t('webhookMethodHint')}
          onChange={(v) => onUpdateConfig({ method: v })}
        />
      </Section>

      <Section title={t('webhookWhat')}>
        {isGet ? (
          <p className="text-muted-foreground text-xs">{t('webhookGetHint')}</p>
        ) : (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="sr-only">{t('webhookWhat')}</legend>
            {(['fields', 'all', 'json'] as const).map((m) => (
              <label
                key={m}
                className="border-border has-checked:border-primary has-checked:bg-primary-soft flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2"
              >
                <input
                  type="radio"
                  name={radioName}
                  checked={mode === m}
                  onChange={() => changeMode(m)}
                  className="accent-primary mt-0.5"
                />
                <span>
                  <span className="text-foreground block text-sm">
                    {t(`webhookModes.${m}`)}
                  </span>
                  <span className="text-muted-foreground block text-[11px]">
                    {t(`webhookModeHints.${m}`)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {(isGet || mode === 'fields') && (
          <FieldRows
            fields={fields}
            onChange={(next) => onUpdateConfig({ fields: next })}
          />
        )}
        {!isGet && mode === 'json' && (
          <JsonBody
            value={body}
            // Older steps have no mode; emptying the box must not switch it.
            onChange={(v) => onUpdateConfig({ body: v, body_mode: 'json' })}
          />
        )}
        <Preview isGet={isGet} mode={mode} fields={fields} />
      </Section>

      <More title={t('webhookHeaders')} count={headers.length}>
        <p className="text-muted-foreground text-[11px]">
          {t('webhookHeadersHint')}
        </p>
        <PairRows
          title={t('webhookHeadersList')}
          addLabel={t('addHeader')}
          removeLabel={t('removeOption')}
          rows={headers}
          keys={['name', 'value']}
          placeholders={[t('headerName'), t('headerValue')]}
          onChange={(rows) => onUpdateConfig({ headers: rows })}
        />
      </More>

      <More title={t('webhookKeep')} count={save.length}>
        <p className="text-muted-foreground text-[11px]">
          {t('webhookKeepHint')}
        </p>
        <PairRows
          title={t('webhookSave')}
          addLabel={t('addSaved')}
          removeLabel={t('removeOption')}
          rows={save}
          keys={['path', 'var_key']}
          placeholders={[t('savePath'), t('saveAs')]}
          clean={{ var_key: (v) => v.replace(/[^a-zA-Z0-9_]/g, '') }}
          onChange={(rows) => onUpdateConfig({ save: rows })}
        />
      </More>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-foreground text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** Optional settings, folded away until used. */
function More({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <details
      open={count > 0 || undefined}
      className="group border-border rounded-lg border"
    >
      <summary className="text-foreground flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-2 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight className="text-muted-foreground h-3.5 w-3.5 transition-transform group-open:rotate-90" />
        {title}
      </summary>
      <div className="flex flex-col gap-2 px-2.5 pb-2.5">{children}</div>
    </details>
  );
}

function FieldRows({
  fields,
  onChange,
}: {
  fields: WebhookField[];
  onChange: (fields: WebhookField[]) => void;
}) {
  const t = useTranslations('Flows.builder.form');
  const { loaded } = useStepOptions();
  const groups = useValueGroups();
  const known = new Map(
    groups.flatMap((g) => g.options).map((o) => [o.code, o])
  );
  const set = (i: number, patch: Partial<WebhookField>) =>
    onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const pick = (i: number, code: string) => {
    if (code === OWN_TEXT) return set(i, { own_text: true, value: '' });
    const field = fields[i];
    // Follow the picked value, unless the author chose a name themselves.
    const before = known.get(field.value)?.name;
    const rename = !field.name.trim() || field.name === before;
    set(i, {
      own_text: false,
      value: code,
      ...(rename && { name: known.get(code)?.name ?? field.name }),
    });
  };

  return (
    <div className="flex flex-col gap-2">
      {fields.length > 0 && (
        <div className="text-muted-foreground grid grid-cols-[1fr_1fr_2rem] gap-2 text-xs">
          <span>{t('webhookSend')}</span>
          <span>{t('webhookSendAs')}</span>
        </div>
      )}
      {fields.map((field, i) => {
        const option = known.get(field.value);
        const ownText =
          field.own_text || (!option && loaded && field.value !== '');
        return (
          <div key={i} className="flex flex-col gap-1.5">
            <div className="grid grid-cols-[1fr_1fr_2rem] items-center gap-2">
              <Select
                value={ownText ? OWN_TEXT : field.value}
                onValueChange={(v) => v && pick(i, v)}
              >
                <SelectTrigger
                  className="bg-muted w-full min-w-0"
                  aria-label={`${t('webhookSend')} ${i + 1}`}
                >
                  <SelectValue className="min-w-0 truncate">
                    {ownText
                      ? t('webhookOwnText')
                      : (option?.label ?? field.value) || (
                          <span className="text-muted-foreground">
                            {t('webhookPickValue')}
                          </span>
                        )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {groups.map((g) => (
                    <SelectGroup key={g.label}>
                      <SelectLabel>{g.label}</SelectLabel>
                      {g.options.map((o) => (
                        <SelectItem key={o.code} value={o.code}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                  <SelectGroup>
                    <SelectItem value={OWN_TEXT}>
                      {t('webhookOwnText')}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Input
                value={field.name}
                aria-label={`${t('webhookSendAs')} ${i + 1}`}
                placeholder={t('webhookNamePlaceholder')}
                onChange={(e) => set(i, { name: e.target.value })}
                className="bg-muted min-w-0"
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${t('removeOption')}: ${field.name || i + 1}`}
                onClick={() => onChange(fields.filter((_, j) => j !== i))}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive/80"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            {ownText && (
              <Input
                value={field.value}
                aria-label={`${t('webhookOwnText')} ${i + 1}`}
                placeholder={t('webhookOwnTextPlaceholder')}
                // Kept as own text while the box is empty or matches a code.
                onChange={(e) =>
                  set(i, { own_text: true, value: e.target.value })
                }
                className="bg-muted"
              />
            )}
          </div>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => onChange([...fields, { name: '', value: '' }])}
      >
        <Plus className="h-3.5 w-3.5" />
        {t('webhookAddField')}
      </Button>
    </div>
  );
}

function JsonBody({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations('Flows.builder.form');
  const ref = useRef<HTMLTextAreaElement>(null);
  const groups = useValueGroups();

  const insert = ({ code }: ValueOption) => {
    const box = ref.current;
    const from = box?.selectionStart ?? value.length;
    const to = box?.selectionEnd ?? from;
    onChange(value.slice(0, from) + code + value.slice(to));
    requestAnimationFrame(() => {
      box?.focus();
      box?.setSelectionRange(from + code.length, from + code.length);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={6}
        spellCheck={false}
        aria-label={t('webhookBody')}
        placeholder={'{\n  "phone": "{{contact.phone}}"\n}'}
        className="bg-muted font-mono text-xs md:text-xs"
      />
      <p className="text-muted-foreground text-[11px]">
        {t('webhookInsertHint')}
      </p>
      {groups.map((g) => (
        <div
          key={g.label}
          className="flex flex-wrap items-center gap-1 text-[11px]"
        >
          <span className="text-muted-foreground">{g.label}:</span>
          {g.options.map((o) => (
            <button
              key={o.code}
              type="button"
              title={o.code}
              onClick={() => insert(o)}
              className="bg-muted hover:bg-primary-soft hover:text-primary rounded px-1.5 py-0.5 transition-colors"
            >
              {o.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** What arrives at the other end, with ‹labels› where real values go. */
function Preview({
  isGet,
  mode,
  fields,
}: {
  isGet: boolean;
  mode: WebhookBodyMode;
  fields: WebhookField[];
}) {
  const t = useTranslations('Flows.builder.form');
  const groups = useValueGroups();
  if (!isGet && mode === 'json') return null;

  const labels = new Map(
    groups.flatMap((g) => g.options).map((o) => [o.code, `‹${o.label}›`])
  );
  const sample = (prefix: string) =>
    Object.fromEntries(
      [...labels]
        .filter(([code]) => code.startsWith(`{{${prefix}.`))
        .map(([code, label]) => [code.slice(prefix.length + 3, -2), label])
    );
  const picked = fields
    .filter((f) => f.name.trim())
    .map((f) => [f.name.trim(), labels.get(f.value) ?? f.value]);
  if ((isGet || mode === 'fields') && picked.length === 0) return null;

  const text = isGet
    ? `?${picked.map(([k, v]) => `${k}=${v}`).join('&')}`
    : JSON.stringify(
        mode === 'fields'
          ? Object.fromEntries(picked)
          : {
              conversation_id: '…',
              contact: { id: '…', ...sample('contact') },
              custom_fields: sample('custom'),
              vars: sample('vars'),
            },
        null,
        2
      );
  return (
    <div>
      <p className="text-muted-foreground mb-1 text-xs">
        {t('webhookPreview')}
      </p>
      <pre className="bg-muted text-muted-foreground max-h-56 overflow-auto rounded-lg p-2.5 text-[11px] break-words whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  );
}
