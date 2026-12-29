'use client';

import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  BUTTON_MAX,
  FIELD_TYPES,
  HELP_MAX,
  LABEL_MAX,
  MAX_FIELDS,
  MAX_OPTIONS,
  MAX_SCREENS,
  OPTION_MAX,
  TITLE_MAX,
  formProblems,
  hasHelp,
  isChoice,
  isQuestion,
  type FieldType,
  type FormField,
  type FormScreen,
} from '@/lib/forms/definition';
import { cn } from '@/lib/utils';
import { FORM_SELECT } from './form-basics';
import { FormPreview } from './form-preview';

interface FieldDraft {
  uid: string;
  type: FieldType;
  label: string;
  help: string;
  required: boolean;
  /** One option per line. */
  options: string;
}
export interface ScreenDraft {
  uid: string;
  title: string;
  button: string;
  fields: FieldDraft[];
}

let counter = 0;
const uid = () => `d${++counter}`;
const blankField = (type: FieldType): FieldDraft => ({
  uid: uid(),
  type,
  label: '',
  help: '',
  required: isQuestion(type),
  options: '',
});
export const blankScreen = (): ScreenDraft => ({ uid: uid(), title: '', button: '', fields: [] });

export const toDrafts = (screens: FormScreen[]): ScreenDraft[] =>
  screens.map((s) => ({
    uid: uid(),
    title: s.title,
    button: s.button,
    fields: s.fields.map((f) => ({
      uid: uid(),
      type: f.type,
      label: f.label,
      help: f.help ?? '',
      required: f.required === true,
      options: (f.options ?? []).join('\n'),
    })),
  }));

export const toScreens = (drafts: ScreenDraft[]): FormScreen[] =>
  drafts.map((s) => ({
    title: s.title,
    button: s.button,
    fields: s.fields.map((f): FormField => ({
      key: '',
      type: f.type,
      label: f.label,
      ...(isQuestion(f.type) && { required: f.required }),
      ...(hasHelp(f.type) && f.help && { help: f.help }),
      ...(isChoice(f.type) && {
        options: f.options.split('\n').map((o) => o.trim()).filter(Boolean),
      }),
    })),
  }));

function swap<T>(list: T[], a: number, b: number): T[] {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export function FormBuilder({
  screens,
  onChange,
  disabled,
  showProblems,
}: {
  screens: ScreenDraft[];
  onChange: (screens: ScreenDraft[]) => void;
  disabled: boolean;
  showProblems: boolean;
}) {
  const t = useTranslations('WhatsAppForms');
  const id = useId();
  const [at, setAt] = useState(0);
  const index = Math.min(at, screens.length - 1);
  const screen = screens[index];
  const problems = showProblems ? formProblems(toScreens(screens)) : [];
  const say = (field?: number) =>
    problems
      .filter((p) => p.screen === index && p.field === field)
      .map((p) => t(`problems.${p.code}`, { max: p.max ?? 0 }));

  const setScreen = (patch: Partial<ScreenDraft>) =>
    onChange(screens.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const setField = (field: string, patch: Partial<FieldDraft>) =>
    setScreen({ fields: screen.fields.map((f) => (f.uid === field ? { ...f, ...patch } : f)) });
  const last = index === screens.length - 1;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {screens.map((s, i) => (
            <button
              key={s.uid}
              type="button"
              aria-pressed={i === index}
              onClick={() => setAt(i)}
              className={cn(
                'max-w-44 truncate rounded-lg border px-3 py-1.5 text-sm transition-colors',
                i === index
                  ? 'border-primary bg-primary/10 text-primary font-medium'
                  : 'border-border text-muted-foreground hover:bg-muted',
                problems.some((p) => p.screen === i) && 'border-destructive'
              )}
            >
              {i + 1}. {s.title || t('screen')}
            </button>
          ))}
          {!disabled && screens.length < MAX_SCREENS && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange([...screens, blankScreen()]);
                setAt(screens.length);
              }}
            >
              <Plus className="h-4 w-4" />
              {t('addScreen')}
            </Button>
          )}
        </div>

        <section className="border-border bg-card space-y-3 rounded-xl border p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
              <Labelled id={`${id}-title`} label={t('screenTitle')} value={screen.title} max={TITLE_MAX}>
                <Input
                  id={`${id}-title`}
                  value={screen.title}
                  disabled={disabled}
                  maxLength={TITLE_MAX}
                  placeholder={t('screenTitlePlaceholder')}
                  onChange={(e) => setScreen({ title: e.target.value })}
                  className="bg-muted"
                />
              </Labelled>
              <Labelled id={`${id}-button`} label={t('screenButton')} value={screen.button} max={BUTTON_MAX}>
                <Input
                  id={`${id}-button`}
                  value={screen.button}
                  disabled={disabled}
                  maxLength={BUTTON_MAX}
                  placeholder={t(last ? 'submitPlaceholder' : 'continuePlaceholder')}
                  onChange={(e) => setScreen({ button: e.target.value })}
                  className="bg-muted"
                />
              </Labelled>
            </div>
            {!disabled && screens.length > 1 && (
              <div className="mt-5 flex">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={index === 0}
                  aria-label={t('screenEarlier')}
                  onClick={() => {
                    onChange(swap(screens, index, index - 1));
                    setAt(index - 1);
                  }}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={last}
                  aria-label={t('screenLater')}
                  onClick={() => {
                    onChange(swap(screens, index, index + 1));
                    setAt(index + 1);
                  }}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('removeScreen')}
                  className="text-destructive hover:text-destructive"
                  onClick={() => {
                    if (screen.fields.length > 0 && !window.confirm(t('removeScreenConfirm'))) return;
                    onChange(screens.filter((_, i) => i !== index));
                    setAt(Math.max(0, index - 1));
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
          <Problems items={say(undefined)} />
        </section>

        {screen.fields.map((f, i) => (
          <article key={f.uid} className="border-border bg-card space-y-3 rounded-xl border p-4">
            <div className="flex items-center gap-2">
              <select
                value={f.type}
                disabled={disabled}
                aria-label={t('fieldType', { n: i + 1 })}
                onChange={(e) => setField(f.uid, { type: e.target.value as FieldType })}
                className={cn(FORM_SELECT, 'w-auto max-w-52')}
              >
                {FIELD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`fieldTypes.${type}`)}
                  </option>
                ))}
              </select>
              {!disabled && (
                <div className="ml-auto flex">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={i === 0}
                    aria-label={t('fieldUp', { n: i + 1 })}
                    onClick={() => setScreen({ fields: swap(screen.fields, i, i - 1) })}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={i === screen.fields.length - 1}
                    aria-label={t('fieldDown', { n: i + 1 })}
                    onClick={() => setScreen({ fields: swap(screen.fields, i, i + 1) })}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('fieldRemove', { n: i + 1 })}
                    className="text-destructive hover:text-destructive"
                    onClick={() => setScreen({ fields: screen.fields.filter((x) => x.uid !== f.uid) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
            <Labelled
              id={`${f.uid}-label`}
              label={t(isQuestion(f.type) ? 'fieldLabel' : 'fieldText')}
              value={f.label}
              max={LABEL_MAX[f.type]}
            >
              {f.type === 'note' ? (
                <textarea
                  id={`${f.uid}-label`}
                  rows={3}
                  value={f.label}
                  disabled={disabled}
                  onChange={(e) => setField(f.uid, { label: e.target.value })}
                  className={FORM_SELECT}
                />
              ) : (
                <Input
                  id={`${f.uid}-label`}
                  value={f.label}
                  disabled={disabled}
                  onChange={(e) => setField(f.uid, { label: e.target.value })}
                  className="bg-muted"
                />
              )}
            </Labelled>
            {hasHelp(f.type) && (
              <Labelled id={`${f.uid}-help`} label={t('fieldHelp')} value={f.help} max={HELP_MAX}>
                <Input
                  id={`${f.uid}-help`}
                  value={f.help}
                  disabled={disabled}
                  maxLength={HELP_MAX}
                  onChange={(e) => setField(f.uid, { help: e.target.value })}
                  className="bg-muted"
                />
              </Labelled>
            )}
            {isChoice(f.type) && (
              <div>
                <label htmlFor={`${f.uid}-options`} className="text-muted-foreground mb-1 block text-xs">
                  {t('fieldOptions', { count: MAX_OPTIONS[f.type]!, max: OPTION_MAX })}
                </label>
                <textarea
                  id={`${f.uid}-options`}
                  rows={4}
                  value={f.options}
                  disabled={disabled}
                  onChange={(e) => setField(f.uid, { options: e.target.value })}
                  className={FORM_SELECT}
                />
              </div>
            )}
            {isQuestion(f.type) && (
              <label className="flex w-fit items-center gap-2 text-sm">
                <Switch
                  checked={f.required}
                  disabled={disabled}
                  onCheckedChange={(required) => setField(f.uid, { required })}
                />
                {t('fieldRequired')}
              </label>
            )}
            <Problems items={say(i)} />
          </article>
        ))}

        {!disabled &&
          (screen.fields.length < MAX_FIELDS ? (
            <div className="border-border rounded-xl border border-dashed p-4">
              <p className="text-muted-foreground mb-2 text-sm">{t('addField')}</p>
              <div className="flex flex-wrap gap-2">
                {FIELD_TYPES.map((type) => (
                  <Button
                    key={type}
                    variant="outline"
                    size="sm"
                    onClick={() => setScreen({ fields: [...screen.fields, blankField(type)] })}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t(`fieldTypes.${type}`)}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">{t('fieldsFull', { max: MAX_FIELDS })}</p>
          ))}
      </div>
      <FormPreview
        screen={toScreens([screen])[0]}
        step={index + 1}
        steps={screens.length}
      />
    </div>
  );
}

function Labelled({
  id,
  label,
  value,
  max,
  children,
}: {
  id: string;
  label: string;
  value: string;
  max: number;
  children: React.ReactNode;
}) {
  const length = value.trim().length;
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground mb-1 flex justify-between gap-2 text-xs">
        <label htmlFor={id}>{label}</label>
        <span className={cn('tabular-nums', length > max && 'text-destructive font-medium')}>
          {length}/{max}
        </span>
      </div>
      {children}
    </div>
  );
}

function Problems({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul role="alert" className="text-destructive space-y-0.5 text-xs">
      {items.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}
