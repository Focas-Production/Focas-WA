'use client';

/** Forms for the template, link, contact, chat, webhook, delay and
 *  hand-over steps. Same contract as the forms in node-config-form.tsx. */

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Input } from '@/components/ui/input';
import { CatalogFields } from '@/components/automations/catalog-fields';
import { AD_KEYS, UTM_KEYS } from '@/lib/flows/utm';
import { TemplateFields } from '@/components/automations/template-fields';
import { useFlowEditor } from '../flow-editor-state';
import type { BuilderNode } from '../shared';
import { useStepOptions } from '../step-options';
import { Choice, NextNodeRow, PairRows, TextRow } from './fields';
import { useAnswerKeys } from './use-values';
import { WebhookFields } from './webhook-form';

interface FormProps {
  node: BuilderNode;
  allNodes: BuilderNode[];
  onUpdateConfig: (patch: Record<string, unknown>) => void;
}

/** `{{vars.name}}` chips the author can use in this chatbot. */
export function PlaceholderHint({
  onInsert,
}: {
  onInsert?: (v: string) => void;
}) {
  const t = useTranslations('Flows.builder.form');
  const answers = useAnswerKeys();
  const codes = ['{{contact.name}}', ...answers.map((k) => `{{vars.${k}}}`)];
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
  const str = (key: string) =>
    typeof cfg[key] === 'string' ? (cfg[key] as string) : '';
  const pick = (list: { id: string; name: string }[], key: string) =>
    withMissing(
      list.map((o) => ({ value: o.id, label: o.name })),
      str(key),
      t('deletedItem'),
      options.loaded
    );
  const append = (key: string) => (code: string) =>
    onUpdateConfig({
      [key]: `${str(key)}${str(key) && !/\s$/.test(str(key)) ? ' ' : ''}${code}`,
    });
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
              options.forms.filter(
                (f) => f.status === 'published' || f.id === str('form_id')
              ),
              'form_id'
            )}
            hint={
              options.loaded &&
              !options.forms.some((f) => f.status === 'published')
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
          <CatalogFields
            products={options.products}
            config={cfg}
            onChange={onUpdateConfig}
          />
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
              <code
                key={k}
                className="bg-muted rounded px-1.5 py-0.5 text-[11px]"
              >
                {`{{vars.${k}}}`}
              </code>
            ))}
          </div>
          {next()}
        </>
      );

    case 'google_sheet': {
      const op = str('operation') || 'append';
      const pairs = (key: string) =>
        (cfg[key] as Record<string, string>[]) ?? [];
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
            <Link
              href="/settings?tab=google"
              className="text-primary hover:underline"
            >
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
          <p className="text-muted-foreground text-[11px]">
            {t(str('ai_agent_id') ? 'aiAgentHint' : 'aiHint')}
          </p>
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
