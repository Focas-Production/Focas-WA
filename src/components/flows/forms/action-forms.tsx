'use client';

/** Forms for the template, link, contact, chat, webhook, delay and
 *  hand-over steps. Same contract as the forms in node-config-form.tsx. */

import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CatalogFields } from '@/components/automations/catalog-fields';
import { AD_KEYS, UTM_KEYS } from '@/lib/flows/utm';
import { TemplateFields } from '@/components/automations/template-fields';
import { useFlowEditor } from '../flow-editor-state';
import type { BuilderNode } from '../shared';
import { useStepOptions } from '../step-options';
import { NextNodeRow, TextRow } from './fields';

interface FormProps {
  node: BuilderNode;
  allNodes: BuilderNode[];
  onUpdateConfig: (patch: Record<string, unknown>) => void;
}

export function Choice({
  label,
  value,
  options,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
}) {
  const selected = options.find((o) => o.value === value);
  return (
    <div>
      <label className="text-muted-foreground mb-1 block text-xs">
        {label}
      </label>
      <Select value={value} onValueChange={(v) => v && onChange(v)}>
        <SelectTrigger className="bg-muted w-full min-w-0" aria-label={label}>
          <SelectValue className="min-w-0 truncate">
            {selected?.label ?? (
              <span className="text-muted-foreground">
                {placeholder ?? '—'}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <p className="text-muted-foreground mt-1 text-[11px]">{hint}</p>}
    </div>
  );
}

/** `{{vars.name}}` chips the author can use in this chatbot. */
export function PlaceholderHint({ onInsert }: { onInsert?: (v: string) => void }) {
  const t = useTranslations('Flows.builder.form');
  const { state } = useFlowEditor();
  const { forms } = useStepOptions();
  const answers = state.nodes.flatMap((n) => {
    if (n.node_type === 'collect_input') return [String(n.config.var_key ?? '')];
    if (n.node_type === 'collect_utm') return [...UTM_KEYS, ...AD_KEYS];
    if (n.node_type === 'send_form') {
      return (forms.find((f) => f.id === n.config.form_id)?.questions ?? []).map((x) => x.key);
    }
    if ((n.node_type === 'webhook' || n.node_type === 'google_sheet') && Array.isArray(n.config.save)) {
      return (n.config.save as { var_key?: string }[]).map(
        (s) => s.var_key ?? ''
      );
    }
    return [];
  });
  const codes = [
    '{{contact.name}}',
    ...[...new Set(answers.filter(Boolean))].map((k) => `{{vars.${k}}}`),
  ];
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-1 text-[11px]">
      <span>{t('placeholders')}</span>
      {codes.map((code) =>
        onInsert ? (
          <button
            key={code}
            type="button"
            onClick={() => onInsert(code)}
            className="bg-muted hover:bg-primary-soft hover:text-primary rounded px-1.5 py-0.5 font-mono transition-colors"
          >
            {code}
          </button>
        ) : (
          <code key={code} className="bg-muted rounded px-1.5 py-0.5">
            {code}
          </code>
        )
      )}
    </div>
  );
}

/** Keeps a deleted item visible instead of silently showing "choose…". */
function withMissing(
  options: { value: string; label: string }[],
  value: string,
  missingLabel: string,
  loaded: boolean
) {
  return value && loaded && !options.some((o) => o.value === value)
    ? [...options, { value, label: missingLabel }]
    : options;
}

export function ActionForm({ node, allNodes, onUpdateConfig }: FormProps) {
  const t = useTranslations('Flows.builder.form');
  const options = useStepOptions();
  const { flow } = useFlowEditor();
  const cfg = node.config;
  const str = (key: string) => (typeof cfg[key] === 'string' ? (cfg[key] as string) : '');
  const pick = (list: { id: string; name: string }[], key: string) =>
    withMissing(
      list.map((o) => ({ value: o.id, label: o.name })),
      str(key),
      t('deletedItem'),
      options.loaded
    );
  const append = (key: string) => (code: string) =>
    onUpdateConfig({ [key]: `${str(key)}${str(key) && !/\s$/.test(str(key)) ? ' ' : ''}${code}` });
  const next = (label = t('thenAdvanceTo')) => (
    <NextNodeRow
      value={str('next_node_key')}
      allNodes={allNodes}
      currentKey={node.node_key}
      onChange={(v) => onUpdateConfig({ next_node_key: v })}
      label={label}
    />
  );

  switch (node.node_type) {
    case 'send_template': {
      const variables = (cfg.variables ?? {}) as Record<string, string>;
      return (
        <>
          <TemplateFields
            templates={options.templates}
            value={{
              template_name: str('template_name'),
              language: str('language'),
              variables,
            }}
            onChange={(v) => onUpdateConfig({ ...v })}
          />
          {Object.keys(variables).length > 0 && <PlaceholderHint />}
          {next(t('advanceAfterSending'))}
        </>
      );
    }

    case 'send_cta_url':
      return (
        <>
          <TextRow
            label={t('bodyText')}
            value={str('text')}
            onChange={(v) => onUpdateConfig({ text: v })}
            rows={3}
          />
          <PlaceholderHint onInsert={append('text')} />
          <TextRow
            label={t('footerText')}
            value={str('footer_text')}
            onChange={(v) => onUpdateConfig({ footer_text: v })}
          />
          <TextRow
            label={t('linkButtonText')}
            value={str('button_text')}
            onChange={(v) => onUpdateConfig({ button_text: v })}
          />
          <TextRow
            label={t('linkUrl')}
            value={str('url')}
            onChange={(v) => onUpdateConfig({ url: v })}
          />
          {next(t('advanceAfterSending'))}
        </>
      );

    case 'send_form': {
      const picked = options.forms.find((f) => f.id === str('form_id'));
      return (
        <>
          <Choice
            label={t('formLabel')}
            value={str('form_id')}
            placeholder={t('pickForm')}
            options={pick(
              options.forms.filter((f) => f.status === 'published' || f.id === str('form_id')),
              'form_id'
            )}
            hint={
              options.loaded && !options.forms.some((f) => f.status === 'published')
                ? t('noForms')
                : undefined
            }
            onChange={(v) => onUpdateConfig({ form_id: v })}
          />
          {picked && picked.status !== 'published' && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {t('formNotPublished')}
            </p>
          )}
          <TextRow
            label={t('bodyText')}
            value={str('text')}
            onChange={(v) => onUpdateConfig({ text: v })}
            rows={3}
          />
          <PlaceholderHint onInsert={append('text')} />
          <TextRow
            label={t('footerText')}
            value={str('footer_text')}
            onChange={(v) => onUpdateConfig({ footer_text: v })}
          />
          <TextRow
            label={t('formButton')}
            value={str('button_text')}
            onChange={(v) => onUpdateConfig({ button_text: v })}
          />
          {next(t('formFilledIn'))}
          <NextNodeRow
            value={str('default_next')}
            allNodes={allNodes}
            currentKey={node.node_key}
            onChange={(v) => onUpdateConfig({ default_next: v })}
            label={t('formOtherReply')}
          />
          <p className="text-muted-foreground text-[11px]">{t('formHint')}</p>
        </>
      );
    }

    case 'send_catalog':
      return (
        <>
          <CatalogFields products={options.products} config={cfg} onChange={onUpdateConfig} />
          <PlaceholderHint onInsert={append('text')} />
          {next(t('advanceAfterSending'))}
        </>
      );

    case 'collect_utm':
      return (
        <>
          <p className="text-muted-foreground text-xs">{t('utmHint')}</p>
          <div className="flex flex-wrap gap-1">
            {[...UTM_KEYS, ...AD_KEYS].map((k) => (
              <code key={k} className="bg-muted rounded px-1.5 py-0.5 text-[11px]">
                {`{{vars.${k}}}`}
              </code>
            ))}
          </div>
          {next()}
        </>
      );

    case 'google_sheet': {
      const op = str('operation') || 'append';
      const pairs = (key: string) => (cfg[key] as Record<string, string>[]) ?? [];
      return (
        <>
          <Choice
            label={t('actionLabel')}
            value={op}
            options={['append', 'find', 'update'].map((o) => ({
              value: o,
              label: t(`sheetOps.${o}`),
            }))}
            onChange={(v) => onUpdateConfig({ operation: v })}
          />
          <TextRow
            label={t('sheetUrl')}
            value={str('spreadsheet')}
            onChange={(v) => onUpdateConfig({ spreadsheet: v })}
          />
          <TextRow
            label={t('sheetTab')}
            value={str('sheet')}
            onChange={(v) => onUpdateConfig({ sheet: v })}
          />
          {op !== 'append' && (
            <div className="grid grid-cols-2 gap-3">
              <TextRow
                label={t('sheetMatchColumn')}
                value={str('match_column')}
                onChange={(v) => onUpdateConfig({ match_column: v })}
              />
              <TextRow
                label={t('sheetMatchValue')}
                value={str('match_value')}
                onChange={(v) => onUpdateConfig({ match_value: v })}
              />
            </div>
          )}
          {op !== 'find' ? (
            <PairRows
              title={t('sheetValues')}
              addLabel={t('sheetAddValue')}
              removeLabel={t('removeOption')}
              rows={pairs('values')}
              keys={['column', 'value']}
              placeholders={[t('sheetColumn'), t('sheetValue')]}
              onChange={(values) => onUpdateConfig({ values })}
            />
          ) : (
            <PairRows
              title={t('webhookSave')}
              addLabel={t('addSaved')}
              removeLabel={t('removeOption')}
              rows={pairs('save')}
              keys={['column', 'var_key']}
              placeholders={[t('sheetColumn'), t('saveAs')]}
              clean={{ var_key: (v) => v.replace(/[^a-zA-Z0-9_]/g, '') }}
              onChange={(save) => onUpdateConfig({ save })}
            />
          )}
          <PlaceholderHint />
          <p className="text-muted-foreground text-[11px]">
            {t('sheetHint')}{' '}
            <Link href="/settings?tab=google" className="text-primary hover:underline">
              {t('sheetSettings')}
            </Link>
          </p>
          {next(t('webhookSuccess'))}
          <NextNodeRow
            value={str('error_next')}
            allNodes={allNodes}
            currentKey={node.node_key}
            onChange={(v) => onUpdateConfig({ error_next: v })}
            label={t(op === 'append' ? 'webhookFailed' : 'sheetFailed')}
          />
        </>
      );
    }

    case 'update_contact':
      return (
        <>
          <Choice
            label={t('contactDetail')}
            value={str('field')}
            options={withMissing(
              [
                ...['name', 'email', 'company'].map((f) => ({
                  value: f,
                  label: t(`contactFields.${f}`),
                })),
                ...options.customFields.map((f) => ({
                  value: `custom:${f.id}`,
                  label: f.name,
                })),
              ],
              str('field'),
              t('deletedItem'),
              options.loaded
            )}
            onChange={(v) => onUpdateConfig({ field: v })}
          />
          <TextRow
            label={t('newValue')}
            value={str('value')}
            onChange={(v) => onUpdateConfig({ value: v })}
          />
          <PlaceholderHint onInsert={append('value')} />
          {next()}
        </>
      );

    case 'assign': {
      const mode = str('mode') || 'team';
      return (
        <>
          <Choice
            label={t('assignMode')}
            value={mode}
            options={['team', 'specific', 'round_robin'].map((m) => ({
              value: m,
              label: t(`assignModes.${m}`),
            }))}
            onChange={(v) => onUpdateConfig({ mode: v })}
          />
          {mode === 'team' && (
            <Choice
              label={t('teamLabel')}
              value={str('team_id')}
              placeholder={t('pickTeam')}
              options={pick(options.teams, 'team_id')}
              hint={
                options.loaded && options.teams.length === 0
                  ? t('noTeams')
                  : t('teamHint')
              }
              onChange={(v) => onUpdateConfig({ team_id: v })}
            />
          )}
          {mode === 'specific' && (
            <Choice
              label={t('agentLabel')}
              value={str('agent_id')}
              placeholder={t('pickAgent')}
              options={pick(options.members, 'agent_id')}
              onChange={(v) => onUpdateConfig({ agent_id: v })}
            />
          )}
          {next()}
        </>
      );
    }

    case 'chat_status':
      return (
        <>
          <Choice
            label={t('chatStatusLabel')}
            value={str('status')}
            options={['open', 'pending', 'closed'].map((s) => ({
              value: s,
              label: t(`chatStatuses.${s}`),
            }))}
            onChange={(v) => onUpdateConfig({ status: v })}
          />
          {next()}
        </>
      );

    case 'subscription':
      return (
        <>
          <Choice
            label={t('actionLabel')}
            value={str('mode')}
            options={['subscribe', 'unsubscribe'].map((m) => ({
              value: m,
              label: t(m),
            }))}
            hint={t('subscriptionHint')}
            onChange={(v) => onUpdateConfig({ mode: v })}
          />
          {next()}
        </>
      );

    case 'delay':
      return (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-muted-foreground mb-1 block text-xs">
                {t('waitFor')}
              </label>
              <Input
                type="number"
                min={1}
                step={1}
                aria-label={t('waitFor')}
                value={cfg.amount === undefined ? '' : String(cfg.amount)}
                onChange={(e) =>
                  onUpdateConfig({
                    amount: e.target.value === '' ? '' : Number(e.target.value),
                  })
                }
                className="bg-muted"
              />
            </div>
            <Choice
              label={t('unit')}
              value={str('unit')}
              options={['minutes', 'hours', 'days'].map((u) => ({
                value: u,
                label: t(`units.${u}`),
              }))}
              onChange={(v) => onUpdateConfig({ unit: v })}
            />
          </div>
          <p className="text-muted-foreground text-[11px]">{t('delayHint')}</p>
          {next()}
        </>
      );

    case 'start_flow': {
      const others = options.flows.filter((f) => f.id !== flow.id);
      const picked = others.find((f) => f.id === str('flow_id'));
      return (
        <>
          <Choice
            label={t('chatbotLabel')}
            value={str('flow_id')}
            placeholder={t('pickChatbot')}
            options={pick(others, 'flow_id')}
            onChange={(v) => onUpdateConfig({ flow_id: v })}
          />
          {picked && picked.status !== 'active' && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {t('chatbotInactive')}
            </p>
          )}
          <p className="text-muted-foreground text-[11px]">
            {t('startFlowHint')}
          </p>
        </>
      );
    }

    case 'ai_handover':
      return (
        <>
          <Choice
            label={t('aiAgent')}
            value={str('ai_agent_id') || 'general'}
            options={[
              { value: 'general', label: t('aiAgentGeneral') },
              ...pick(options.aiAgents, 'ai_agent_id'),
            ]}
            onChange={(v) =>
              onUpdateConfig({ ai_agent_id: v === 'general' ? '' : v })
            }
          />
          {options.aiAgents.some(
            (a) => a.id === str('ai_agent_id') && !a.is_active
          ) && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {t('aiAgentOff')}
            </p>
          )}
          <TextRow
            label={t('aiIntro')}
            value={str('text')}
            onChange={(v) => onUpdateConfig({ text: v })}
            rows={3}
          />
          <p className="text-muted-foreground text-[11px]">{t(str('ai_agent_id') ? 'aiAgentHint' : 'aiHint')}</p>
        </>
      );

    case 'webhook':
      return (
        <>
          <WebhookFields cfg={cfg} onUpdateConfig={onUpdateConfig} />
          {next(t('webhookSuccess'))}
          <NextNodeRow
            value={str('error_next')}
            allNodes={allNodes}
            currentKey={node.node_key}
            onChange={(v) => onUpdateConfig({ error_next: v })}
            label={t('webhookFailed')}
          />
        </>
      );

    default:
      return null;
  }
}

function WebhookFields({
  cfg,
  onUpdateConfig,
}: {
  cfg: Record<string, unknown>;
  onUpdateConfig: (patch: Record<string, unknown>) => void;
}) {
  const t = useTranslations('Flows.builder.form');
  const method = (cfg.method as string) || 'POST';
  return (
    <>
      <div className="grid grid-cols-[6rem_1fr] gap-3">
        <Choice
          label={t('webhookMethod')}
          value={method}
          options={['POST', 'GET'].map((m) => ({ value: m, label: m }))}
          onChange={(v) => onUpdateConfig({ method: v })}
        />
        <TextRow
          label={t('webhookUrl')}
          value={(cfg.url as string) ?? ''}
          onChange={(v) => onUpdateConfig({ url: v })}
        />
      </div>
      <PairRows
        title={t('webhookHeaders')}
        addLabel={t('addHeader')}
        removeLabel={t('removeOption')}
        rows={(cfg.headers as Record<string, string>[]) ?? []}
        keys={['name', 'value']}
        placeholders={[t('headerName'), t('headerValue')]}
        onChange={(headers) => onUpdateConfig({ headers })}
      />
      {method === 'POST' && (
        <div>
          <TextRow
            label={t('webhookBody')}
            value={(cfg.body as string) ?? ''}
            onChange={(v) => onUpdateConfig({ body: v })}
            rows={4}
          />
          <p className="text-muted-foreground mt-1 text-[11px]">
            {t('webhookBodyHint')}
          </p>
        </div>
      )}
      <PlaceholderHint />
      <PairRows
        title={t('webhookSave')}
        addLabel={t('addSaved')}
        removeLabel={t('removeOption')}
        rows={(cfg.save as Record<string, string>[]) ?? []}
        keys={['path', 'var_key']}
        placeholders={[t('savePath'), t('saveAs')]}
        clean={{ var_key: (v) => v.replace(/[^a-zA-Z0-9_]/g, '') }}
        onChange={(save) => onUpdateConfig({ save })}
      />
    </>
  );
}

/** Small two-column list editor: headers, saved values. */
function PairRows({
  title,
  addLabel,
  removeLabel,
  rows,
  keys,
  placeholders,
  clean = {},
  onChange,
}: {
  title: string;
  addLabel: string;
  removeLabel: string;
  rows: Record<string, string>[];
  keys: [string, string];
  placeholders: [string, string];
  clean?: Record<string, (v: string) => string>;
  onChange: (rows: Record<string, string>[]) => void;
}) {
  const set = (i: number, key: string, value: string) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  return (
    <div>
      <span className="text-muted-foreground mb-1 block text-xs">{title}</span>
      <div className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <div key={i} className="flex items-center gap-2">
            {keys.map((key, k) => (
              <Input
                key={key}
                value={row[key] ?? ''}
                aria-label={`${placeholders[k]} ${i + 1}`}
                placeholder={placeholders[k]}
                onChange={(e) =>
                  set(i, key, clean[key]?.(e.target.value) ?? e.target.value)
                }
                className="bg-muted min-w-0 flex-1 text-xs"
              />
            ))}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${removeLabel}: ${title} ${i + 1}`}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
              className="shrink-0 text-red-400 hover:bg-red-500/10 hover:text-red-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="mt-1"
        onClick={() => onChange([...rows, { [keys[0]]: '', [keys[1]]: '' }])}
      >
        <Plus className="h-3.5 w-3.5" />
        {addLabel}
      </Button>
    </div>
  );
}
