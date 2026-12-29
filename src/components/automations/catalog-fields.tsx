'use client';

/** Fields of a catalog message, for the rule builder and the chatbot step. */

import { useId, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { MAX_CATALOG_PRODUCTS, parseCatalog } from '@/lib/whatsapp/catalog';
import { cn } from '@/lib/utils';

export interface CatalogProduct {
  retailer_id: string;
  name: string | null;
  catalog_id: string | null;
}

const FIELD =
  'w-full min-w-0 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none';
const LABEL = 'text-muted-foreground mb-1 block text-xs font-medium';

export function CatalogFields({
  products,
  config,
  onChange,
}: {
  products: CatalogProduct[];
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const t = useTranslations('CatalogFields');
  const id = useId();
  const [query, setQuery] = useState('');
  const c = parseCatalog(config);
  const chosen = c.products ?? [];
  const q = query.trim().toLowerCase();
  const nameOf = (p: CatalogProduct) => p.name || p.retailer_id;
  // Removed products stay visible, or they couldn't be unticked.
  const all = [
    ...products,
    ...chosen
      .filter((x) => !products.some((p) => p.retailer_id === x))
      .map((x) => ({ retailer_id: x, name: t('removed', { id: x }), catalog_id: null })),
  ];
  const shown = all.filter((p) => !q || `${nameOf(p)} ${p.retailer_id}`.toLowerCase().includes(q));
  const text = (key: 'text' | 'header_text' | 'footer_text', rows = 0) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={LABEL}>
        {t(key)}
      </label>
      {rows ? (
        <textarea
          id={`${id}-${key}`}
          rows={rows}
          value={c[key] ?? ''}
          onChange={(e) => onChange({ [key]: e.target.value })}
          className={FIELD}
        />
      ) : (
        <input
          id={`${id}-${key}`}
          value={c[key] ?? ''}
          onChange={(e) => onChange({ [key]: e.target.value })}
          className={FIELD}
        />
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label={t('what')} className="grid grid-cols-2 gap-2">
        {(['catalog', 'products'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={c.mode === mode}
            onClick={() => onChange({ mode })}
            className={cn(
              'rounded-lg border px-3 py-2 text-sm transition-colors',
              c.mode === mode
                ? 'border-primary bg-primary/10 text-primary font-medium'
                : 'border-border text-muted-foreground hover:bg-muted'
            )}
          >
            {t(`modes.${mode}`)}
          </button>
        ))}
      </div>
      {c.mode === 'products' && chosen.length > 1 && text('header_text')}
      {text('text', 3)}
      {text('footer_text')}
      {c.mode === 'products' && (
        <fieldset className="min-w-0">
          <legend className={LABEL}>
            {t('products', { count: chosen.length, max: MAX_CATALOG_PRODUCTS })}
          </legend>
          {all.length === 0 ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">{t('noProducts')}</p>
          ) : (
            <>
              {all.length > 8 && (
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('search')}
                  aria-label={t('search')}
                  className={cn(FIELD, 'mb-2')}
                />
              )}
              <div className="border-border max-h-52 space-y-0.5 overflow-y-auto rounded-lg border p-1.5">
                {shown.map((p) => {
                  const on = chosen.includes(p.retailer_id);
                  return (
                    <label
                      key={p.retailer_id}
                      className="hover:bg-muted flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && chosen.length >= MAX_CATALOG_PRODUCTS}
                        onChange={() =>
                          onChange({
                            products: on
                              ? chosen.filter((x) => x !== p.retailer_id)
                              : [...chosen, p.retailer_id],
                          })
                        }
                        className="accent-primary"
                      />
                      <span className="min-w-0 truncate">{nameOf(p)}</span>
                    </label>
                  );
                })}
                {shown.length === 0 && (
                  <p className="text-muted-foreground p-2 text-xs">{t('noMatch')}</p>
                )}
              </div>
            </>
          )}
          {all.length > 0 && !products.some((p) => p.catalog_id) && (
            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t('noCatalogId')}</p>
          )}
          <Link
            href="/settings?tab=products"
            className="text-primary mt-1 inline-block text-xs hover:underline"
          >
            {t('manage')}
          </Link>
        </fieldset>
      )}
      <p className="text-muted-foreground text-xs">{t('hint')}</p>
    </div>
  );
}
