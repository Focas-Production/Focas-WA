/**
 * Catalog messages: the whole catalog behind one button, or chosen products.
 * Shared by the rule action, the chatbot step and both editors.
 */

import { INTERACTIVE_LIMITS } from './meta-api'

export interface CatalogConfig {
  mode: 'catalog' | 'products'
  text: string
  footer_text?: string
  /** Shown above a list of several products. */
  header_text?: string
  /** `catalog_products.retailer_id`, in display order. */
  products?: string[]
}

export const MAX_CATALOG_PRODUCTS = 30

export function parseCatalog(config: Record<string, unknown>): CatalogConfig {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  return {
    mode: config.mode === 'products' ? 'products' : 'catalog',
    text: str(config.text),
    footer_text: str(config.footer_text),
    header_text: str(config.header_text),
    products: Array.isArray(config.products)
      ? [...new Set(config.products.filter((p): p is string => typeof p === 'string' && p !== ''))]
      : [],
  }
}

/** Everything that would stop the message, per field. */
export function catalogProblems(config: Record<string, unknown>): { field: string; message: string }[] {
  const c = parseCatalog(config)
  const out: { field: string; message: string }[] = []
  const limit = (field: string, value: string | undefined, max: number, name: string) => {
    if (value && value.length > max) {
      out.push({ field, message: `The ${name} is over ${max} characters (WhatsApp limit).` })
    }
  }
  if (!c.text.trim()) out.push({ field: 'text', message: 'Write the message shown with the catalog.' })
  limit('text', c.text, INTERACTIVE_LIMITS.bodyMaxLength, 'message')
  limit('footer_text', c.footer_text, INTERACTIVE_LIMITS.footerMaxLength, 'small text')
  if (c.mode === 'products') {
    const count = c.products!.length
    if (count === 0) out.push({ field: 'products', message: 'Choose at least one product.' })
    if (count > MAX_CATALOG_PRODUCTS) {
      out.push({ field: 'products', message: `Choose at most ${MAX_CATALOG_PRODUCTS} products (WhatsApp limit).` })
    }
    if (count > 1 && !c.header_text!.trim()) {
      out.push({ field: 'header_text', message: 'Write a heading for the product list.' })
    }
    limit('header_text', c.header_text, INTERACTIVE_LIMITS.headerTextMaxLength, 'heading')
  }
  return out
}

/** Meta's `interactive` object. `catalogId` is only needed for products. */
export function catalogMessage(c: CatalogConfig, catalogId: string | null): Record<string, unknown> {
  const body = { body: { text: c.text } }
  const footer = c.footer_text?.trim() ? { footer: { text: c.footer_text.trim() } } : {}
  if (c.mode === 'catalog') {
    return { type: 'catalog_message', ...body, ...footer, action: { name: 'catalog_message' } }
  }
  if (c.products!.length === 1) {
    return {
      type: 'product',
      ...body,
      ...footer,
      action: { catalog_id: catalogId, product_retailer_id: c.products![0] },
    }
  }
  const header = c.header_text!.trim()
  return {
    type: 'product_list',
    header: { type: 'text', text: header },
    ...body,
    ...footer,
    action: {
      catalog_id: catalogId,
      sections: [
        {
          title: header.slice(0, INTERACTIVE_LIMITS.listRowTitleMaxLength),
          product_items: c.products!.map((id) => ({ product_retailer_id: id })),
        },
      ],
    },
  }
}
