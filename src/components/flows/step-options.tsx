'use client';

/**
 * Things a step can point at — templates, teams, teammates, tags, contact
 * fields, other chatbots. Loaded once per editor and shared by the forms (to
 * pick by name) and the step cards (to show a name instead of an id).
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { createClient } from '@/lib/supabase/client';
import type { CatalogProduct } from '@/components/automations/catalog-fields';
import { answerColumns, type FormScreen } from '@/lib/forms/definition';
import type { AccountMember, MessageTemplate } from '@/types';

export interface Named {
  id: string;
  name: string;
}
export type TemplateOption = MessageTemplate;

export interface FormOption extends Named {
  status: string;
  /** Its questions; empty for one made outside the CRM. */
  questions: { key: string; label: string }[];
}

interface StepOptions {
  loaded: boolean;
  tags: Named[];
  templates: TemplateOption[];
  customFields: Named[];
  flows: (Named & { status: string })[];
  aiAgents: (Named & { is_active: boolean })[];
  forms: FormOption[];
  products: CatalogProduct[];
  teams: Named[];
  members: Named[];
  /** id → name across every list above. */
  names: Map<string, string>;
}

const EMPTY: StepOptions = {
  loaded: false,
  tags: [],
  templates: [],
  customFields: [],
  flows: [],
  aiAgents: [],
  forms: [],
  products: [],
  teams: [],
  members: [],
  names: new Map(),
};

const Ctx = createContext<StepOptions>(EMPTY);
export const useStepOptions = () => useContext(Ctx);

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export function StepOptionsProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<Omit<StepOptions, 'names'>>(EMPTY);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = createClient();
      const [tags, templates, fields, flows, aiAgents, forms, products, teams, members] =
        await Promise.all([
          db.from('tags').select('id, name').order('name'),
          // Anything not approved is refused by WhatsApp when sent.
          db
            .from('message_templates')
            .select(
              'id, name, language, body_text, header_type, header_content, footer_text, buttons'
            )
            .eq('status', 'APPROVED')
            .order('name'),
          db
            .from('custom_fields')
            .select('id, name:field_name')
            .order('field_name'),
          db.from('flows').select('id, name, status').order('name'),
          db.from('ai_agents').select('id, name, is_active').order('name'),
          db.from('wa_forms').select('id, name, status, screens').order('name'),
          db
            .from('catalog_products')
            .select('retailer_id, name, catalog_id')
            .order('name'),
          getJson<{ teams: Named[] }>('/api/teams'),
          getJson<{ members: AccountMember[] }>('/api/account/members'),
        ]);
      if (cancelled) return;
      setOptions({
        loaded: true,
        tags: (tags.data as Named[] | null) ?? [],
        templates: ((templates.data as TemplateOption[] | null) ?? []).map(
          (tpl) => ({ ...tpl, language: tpl.language || 'en_US' })
        ),
        customFields: (fields.data as Named[] | null) ?? [],
        flows: (flows.data as StepOptions['flows'] | null) ?? [],
        aiAgents: (aiAgents.data as StepOptions['aiAgents'] | null) ?? [],
        forms: (
          (forms.data as (Named & { status: string; screens: FormScreen[] | null })[] | null) ?? []
        ).map(({ screens, ...f }) => ({ ...f, questions: answerColumns(screens) })),
        products: (products.data as CatalogProduct[] | null) ?? [],
        teams: teams?.teams ?? [],
        members: (members?.members ?? []).map((m) => ({
          id: m.user_id,
          name: m.full_name || m.email || m.user_id,
        })),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<StepOptions>(
    () => ({
      ...options,
      names: new Map(
        [
          ...options.tags,
          ...options.flows,
          ...options.aiAgents,
          ...options.forms,
          ...options.teams,
          ...options.members,
          ...options.customFields.map((f) => ({ ...f, id: `custom:${f.id}` })),
        ].map((o) => [o.id, o.name])
      ),
    }),
    [options]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
