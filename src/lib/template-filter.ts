/**
 * Client-side filtering for the Settings → Templates list.
 *
 * Category matching is case-insensitive because rows synced from Meta
 * and rows created locally have historically used different casings
 * ("MARKETING" vs "Marketing").
 */

export const TEMPLATE_CATEGORY_FILTERS = [
  'ALL',
  'MARKETING',
  'UTILITY',
  'AUTHENTICATION',
] as const;

export type TemplateCategoryFilter = (typeof TEMPLATE_CATEGORY_FILTERS)[number];

interface FilterableTemplate {
  name?: string | null;
  category?: string | null;
}

function categoryKey(category: string | null | undefined): string {
  return (category ?? '').trim().toUpperCase();
}

export function countTemplatesByCategory(
  templates: readonly FilterableTemplate[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const tpl of templates) {
    const key = categoryKey(tpl.category);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export function filterTemplates<T extends FilterableTemplate>(
  templates: readonly T[],
  search: string,
  category: TemplateCategoryFilter,
): T[] {
  const q = search.trim().toLowerCase();
  return templates.filter(
    (tpl) =>
      (category === 'ALL' || categoryKey(tpl.category) === category) &&
      (!q || (tpl.name ?? '').toLowerCase().includes(q)),
  );
}
