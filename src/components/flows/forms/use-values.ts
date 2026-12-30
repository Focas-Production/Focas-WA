'use client';

/** What an author can put into a step: contact details, custom fields and
 *  the answers saved earlier in this chatbot. */

import { useTranslations } from 'next-intl';

import { CONTACT_PLACEHOLDERS } from '@/lib/flows/interpolate';
import { AD_KEYS, UTM_KEYS } from '@/lib/flows/utm';
import { useFlowEditor } from '../flow-editor-state';
import { slugify } from '../shared';
import { useStepOptions } from '../step-options';

/** Names usable as `{{vars.name}}` in this chatbot. */
export function useAnswerKeys(): string[] {
  const { state } = useFlowEditor();
  const { forms } = useStepOptions();
  const answers = state.nodes.flatMap((n) => {
    if (n.node_type === 'collect_input')
      return [String(n.config.var_key ?? '')];
    if (n.node_type === 'collect_utm') return [...UTM_KEYS, ...AD_KEYS];
    if (n.node_type === 'send_form') {
      return (
        forms.find((f) => f.id === n.config.form_id)?.questions ?? []
      ).map((x) => x.key);
    }
    if (
      (n.node_type === 'webhook' || n.node_type === 'google_sheet') &&
      Array.isArray(n.config.save)
    ) {
      return (n.config.save as { var_key?: string }[]).map(
        (s) => s.var_key ?? ''
      );
    }
    return [];
  });
  return [...new Set(answers.filter(Boolean))];
}

export interface ValueOption {
  /** The placeholder, e.g. `{{contact.phone}}`. */
  code: string;
  label: string;
  /** What the receiving system could call it. */
  name: string;
}

export function useValueGroups(): { label: string; options: ValueOption[] }[] {
  const t = useTranslations('Flows.builder.form');
  const { customFields } = useStepOptions();
  const answers = useAnswerKeys();
  return [
    {
      label: t('valueGroups.contact'),
      options: CONTACT_PLACEHOLDERS.map((f) => ({
        code: `{{contact.${f}}}`,
        label: t(`contactFields.${f}`),
        name: f,
      })),
    },
    {
      label: t('valueGroups.custom'),
      options: customFields
        // Braces would end the placeholder early.
        .filter(
          (f, i) =>
            f.name.trim() &&
            !/[{}]/.test(f.name) &&
            customFields.findIndex((o) => o.name.trim() === f.name.trim()) === i
        )
        .map((f) => ({
          code: `{{custom.${f.name.trim()}}}`,
          label: f.name,
          name: slugify(f.name, 'custom_field'),
        })),
    },
    {
      label: t('valueGroups.answers'),
      options: answers.map((k) => ({
        code: `{{vars.${k}}}`,
        label: k,
        name: k,
      })),
    },
  ].filter((g) => g.options.length > 0);
}
