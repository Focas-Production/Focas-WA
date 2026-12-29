import type { MessageTemplate } from '@/types'
import { buildSendComponents, type SendTimeParams } from './template-send-builder'
import { resolveTemplateSendParams } from './template-send-params'
import { extractVariableKeys } from './template-validators'

/** Values a rule, chatbot or sequence stores for a template: variables by
 *  name, and `button.<index>` for the changing end of a link button. */

const BUTTON = /^button\.(\d+)$/

type Fields = Pick<MessageTemplate, 'body_text' | 'header_type' | 'header_content' | 'buttons'>

/** Every value the template needs, in reading order. */
export function templateValueKeys(template: Partial<Fields>): string[] {
  return [
    ...new Set([
      ...(template.header_type === 'text' ? extractVariableKeys(template.header_content ?? '') : []),
      ...extractVariableKeys(template.body_text ?? ''),
      ...(template.buttons ?? []).flatMap((b, i) =>
        b.type === 'URL' && extractVariableKeys(b.url).length > 0 ? [`button.${i}`] : [],
      ),
    ]),
  ]
}

/** `{{name}}`, or the text of the button the value belongs to. */
export function templateValueLabel(template: Partial<Fields> | undefined, key: string): string {
  const index = key.match(BUTTON)?.[1]
  if (index === undefined) return `{{${key}}}`
  return template?.buttons?.[Number(index)]?.text ?? `button ${Number(index) + 1}`
}

/** Stored values → what the sender needs. Throws naming the missing value. */
export function resolveStoredValues(
  template: MessageTemplate,
  values: Record<string, string>,
): SendTimeParams {
  const named: Record<string, string> = {}
  const buttonParams: Record<string, string> = {}
  const known = new Set(templateValueKeys(template))
  for (const [key, value] of Object.entries(values)) {
    // Left over from an earlier version of the template.
    if (!known.has(key)) continue
    const index = key.match(BUTTON)?.[1]
    if (index === undefined) named[key] = value
    else buttonParams[index] = value
  }
  const params = resolveTemplateSendParams(template, { ...named, buttonParams })
  buildSendComponents(template, params)
  return params
}
