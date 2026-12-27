'use client';

/**
 * "What starts this flow?" — trigger type + keywords. Shown at the top
 * of the list view and inside the Start step's panel on the diagram, so
 * diagram users no longer have to switch views to find it.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFlowEditor, type BuilderState } from './flow-editor-state';
import { IssueLine } from './validation-panel';

// ============================================================
// Keyword trigger input
// ============================================================

/**
 * Comma-separated keyword entry. Keeps a local draft string so the
 * comma (and trailing space) the user types survive until they're done
 * — parsing into the keywords array on every keystroke stripped the
 * trailing comma the instant it was typed, making it impossible to
 * start a second keyword (issue #234). Keywords are saved on every
 * keystroke (closing the side panel with Esc never fires blur, which
 * would lose them); only the displayed text waits for blur / Enter to
 * be cleaned up. Seeded once on mount; the
 * component unmounts/remounts when the trigger type changes, so the
 * seed stays in sync. Mirrors the automations builder's KeywordMatchConfig.
 */
function KeywordsInput({
  keywords,
  onChange,
  t,
}: {
  keywords: string[];
  onChange: (keywords: string[]) => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const [draft, setDraft] = useState(keywords.join(', '));

  const parse = (text: string) =>
    text
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
  const tidyDraft = () => setDraft(parse(draft).join(', '));

  return (
    <Input
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(parse(e.target.value));
      }}
      onBlur={tidyDraft}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          tidyDraft();
        }
      }}
      placeholder={t('keywordsPlaceholder')}
      className="bg-muted"
    />
  );
}

// ============================================================
// Trigger panel
// ============================================================

export function TriggerPanel() {
  const t = useTranslations('Flows.builder');
  const { state, setState, issues } = useFlowEditor();
  const triggerIssues = issues.filter((i) => i.scope === 'trigger');
  const triggerLabels: Record<BuilderState['trigger_type'], string> = {
    keyword: t('triggerKeywordTitle'),
    first_inbound_message: t('triggerFirstInboundTitle'),
    manual: t('triggerManualTitle'),
  };
  return (
    <div>
      <h2 className="text-foreground mb-3 text-sm font-semibold">
        {t('triggerTitle')}
      </h2>
      <div className="flex flex-col gap-3">
        <div>
          <label className="text-muted-foreground mb-1 block text-xs">
            {t('whenLabel')}
          </label>
          <Select
            value={state.trigger_type}
            onValueChange={(v) =>
              setState((s) => ({
                ...s,
                trigger_type: v as BuilderState['trigger_type'],
                trigger_config:
                  v === 'keyword' ? { keywords: [] } : {},
              }))
            }
          >
            <SelectTrigger className="bg-muted w-full">
              <SelectValue>{triggerLabels[state.trigger_type]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="keyword">
                {t('triggerKeywordTitle')}
              </SelectItem>
              <SelectItem value="first_inbound_message">
                {t('triggerFirstInboundTitle')}
              </SelectItem>
              <SelectItem value="manual">
                {t('triggerManualTitle')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {state.trigger_type === 'keyword' && (
          <div>
            <label className="text-muted-foreground mb-1 block text-xs">
              {t('keywordsLabel')}
            </label>
            <KeywordsInput
              keywords={
                Array.isArray(state.trigger_config.keywords)
                  ? (state.trigger_config.keywords as string[])
                  : []
              }
              onChange={(keywords) =>
                setState((s) => ({
                  ...s,
                  trigger_config: { ...s.trigger_config, keywords },
                }))
              }
              t={t}
            />
          </div>
        )}
      </div>
      {triggerIssues.length > 0 && (
        <div className="mt-3 flex flex-col gap-1">
          {triggerIssues.map((i, ix) => (
            <IssueLine key={ix} issue={i} />
          ))}
        </div>
      )}
    </div>
  );
}
