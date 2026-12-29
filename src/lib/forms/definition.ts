/**
 * What a WhatsApp Flow (called "form" in code, since "flow" already means
 * chatbot here) looks like while it is being built, its translation into
 * Meta's Flow JSON, and turning a customer's answers back into plain text.
 *
 * Pure: the editor, the API routes and the webhook all use it.
 * Limits: https://developers.facebook.com/docs/whatsapp/flows/reference/components
 */

export const FORM_CATEGORIES = [
  'LEAD_GENERATION',
  'APPOINTMENT_BOOKING',
  'SURVEY',
  'CONTACT_US',
  'CUSTOMER_SUPPORT',
  'SIGN_UP',
  'SIGN_IN',
  'OTHER',
] as const
export type FormCategory = (typeof FORM_CATEGORIES)[number]
export type FormStatus = 'draft' | 'published' | 'retired'

export const FIELD_TYPES = [
  'text', 'paragraph', 'email', 'phone', 'number', 'date',
  'dropdown', 'radio', 'checkbox', 'consent',
  'heading', 'note',
] as const
export type FieldType = (typeof FIELD_TYPES)[number]

export interface FormField {
  /** Name of the answer, e.g. `full_name`. Empty for text blocks. */
  key: string
  type: FieldType
  label: string
  help?: string
  required?: boolean
  options?: string[]
}
export interface FormScreen {
  title: string
  button: string
  fields: FormField[]
}

export const FORM_NAME_MAX = 120
export const MAX_SCREENS = 8
export const MAX_FIELDS = 20
export const TITLE_MAX = 60
export const BUTTON_MAX = 35
/** Text on the chat button that opens the form. */
export const FORM_BUTTON_MAX = 30
export const HELP_MAX = 80
/** Meta's label limits. */
export const LABEL_MAX: Record<FieldType, number> = {
  text: 20, paragraph: 20, email: 20, phone: 20, number: 20, dropdown: 20,
  radio: 30, checkbox: 30, date: 40, consent: 120, heading: 80, note: 1000,
}
export const OPTION_MAX = 30
export const MAX_OPTIONS: Partial<Record<FieldType, number>> = {
  dropdown: 100, radio: 20, checkbox: 20,
}

export const isChoice = (type: FieldType) => type in MAX_OPTIONS
/** Text blocks show something and ask nothing. */
export const isQuestion = (type: FieldType) => type !== 'heading' && type !== 'note'
export const hasHelp = (type: FieldType) =>
  ['text', 'paragraph', 'email', 'phone', 'number', 'date'].includes(type)

/** Added to every answer so it can be matched to its form without a token. */
const FORM_ID_KEY = 'form_id'
const RESERVED = new Set(['flow_token', FORM_ID_KEY])

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Answer name from a question, unique within the form. */
function keyFor(label: string, taken: Set<string>): string {
  let base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 40)
  // Nothing left of e.g. a Tamil or Korean question.
  if (!base || RESERVED.has(base)) base = 'question'
  let key = base
  for (let i = 2; taken.has(key); i += 1) key = `${base}_${i}`
  taken.add(key)
  return key
}

/** Whatever was sent in, as a well-formed (maybe incomplete) list of screens. */
export function normalizeScreens(input: unknown): FormScreen[] {
  const taken = new Set<string>()
  return (Array.isArray(input) ? input : []).slice(0, MAX_SCREENS).filter(isObject).map((s) => ({
    title: str(s.title, TITLE_MAX),
    button: str(s.button, BUTTON_MAX),
    fields: (Array.isArray(s.fields) ? s.fields : [])
      .slice(0, MAX_FIELDS)
      .filter((f): f is Record<string, unknown> =>
        isObject(f) && FIELD_TYPES.includes(f.type as FieldType))
      .map((f) => {
        const type = f.type as FieldType
        const label = str(f.label, 1000)
        const field: FormField = { key: isQuestion(type) ? keyFor(label, taken) : '', type, label }
        if (isQuestion(type)) field.required = f.required === true
        if (hasHelp(type) && str(f.help, HELP_MAX)) field.help = str(f.help, HELP_MAX)
        if (isChoice(type)) {
          field.options = (Array.isArray(f.options) ? f.options : [])
            .map((o) => str(o, 200))
            .slice(0, MAX_OPTIONS[type])
        }
        return field
      }),
  }))
}

export interface FormProblem {
  screen: number
  /** Index of the question; absent when it's about the screen. */
  field?: number
  /** Translation key under WhatsAppForms.problems. */
  code:
    | 'noScreens' | 'title' | 'button' | 'noQuestions' | 'empty' | 'label' | 'labelLong'
    | 'options' | 'optionBlank' | 'optionLong' | 'optionTwice' | 'symbols'
  max?: number
}

/** `${…}` and leading backticks are code to WhatsApp, not text. */
const isCode = (text: string) => text.includes('${') || text.startsWith('`')

/** Everything WhatsApp would refuse, in the order the author sees it. */
export function formProblems(screens: FormScreen[]): FormProblem[] {
  const out: FormProblem[] = []
  if (screens.length === 0) return [{ screen: 0, code: 'noScreens' }]
  screens.forEach((s, screen) => {
    if (!s.title.trim()) out.push({ screen, code: 'title' })
    if (!s.button.trim()) out.push({ screen, code: 'button' })
    if (isCode(s.title) || isCode(s.button)) out.push({ screen, code: 'symbols' })
    if (s.fields.length === 0) out.push({ screen, code: 'empty' })
    s.fields.forEach((f, field) => {
      const add = (code: FormProblem['code'], max?: number) => out.push({ screen, field, code, max })
      const label = f.label.trim()
      if (!label) add('label')
      else if (label.length > LABEL_MAX[f.type]) add('labelLong', LABEL_MAX[f.type])
      if ([label, f.help ?? '', ...(f.options ?? [])].some(isCode)) add('symbols')
      if (!isChoice(f.type)) return
      const options = (f.options ?? []).map((o) => o.trim())
      if (options.length === 0) add('options')
      else if (options.some((o) => !o)) add('optionBlank')
      if (options.some((o) => o.length > OPTION_MAX)) add('optionLong', OPTION_MAX)
      const filled = options.filter(Boolean).map((o) => o.toLowerCase())
      if (new Set(filled).size < filled.length) add('optionTwice')
    })
  })
  if (!screens.some((s) => s.fields.some((f) => isQuestion(f.type)))) {
    out.push({ screen: 0, code: 'noQuestions' })
  }
  return out
}

/** The recommended Flow JSON version in Meta's changelog. */
const FLOW_JSON_VERSION = '7.3'
/** Screen names may only hold letters and underscores. */
const screenId = (i: number) => `SCREEN_${String.fromCharCode(65 + i)}`

function component(f: FormField): Record<string, unknown> {
  const base = { name: f.key, label: f.label, required: f.required === true }
  const help = f.help ? { 'helper-text': f.help } : {}
  const choices = (f.options ?? []).map((title, i) => ({ id: `o${i}`, title }))
  switch (f.type) {
    case 'heading':
      return { type: 'TextSubheading', text: f.label }
    case 'note':
      return { type: 'TextBody', text: f.label }
    case 'paragraph':
      return { type: 'TextArea', ...base, ...help }
    case 'date':
      return { type: 'DatePicker', ...base, ...help }
    case 'dropdown':
      return { type: 'Dropdown', ...base, 'data-source': choices }
    case 'radio':
      return { type: 'RadioButtonsGroup', ...base, 'data-source': choices }
    case 'checkbox':
      return { type: 'CheckboxGroup', ...base, 'data-source': choices }
    case 'consent':
      return { type: 'OptIn', ...base }
    default:
      return { type: 'TextInput', ...base, ...help, 'input-type': f.type }
  }
}

/** Meta's Flow JSON. Call only once formProblems() finds nothing. */
export function toFlowJson(screens: FormScreen[], formId: string): string {
  const last = screens.length - 1
  const answers = Object.fromEntries(
    screens.flatMap((s, i) =>
      s.fields
        .filter((f) => isQuestion(f.type))
        .map((f) => [f.key, i === last ? `\${form.${f.key}}` : `\${screen.${screenId(i)}.form.${f.key}}`]),
    ),
  )
  return JSON.stringify({
    version: FLOW_JSON_VERSION,
    screens: screens.map((s, i) => ({
      id: screenId(i),
      title: s.title,
      ...(i === last && { terminal: true, success: true }),
      layout: {
        type: 'SingleColumnLayout',
        children: [
          ...s.fields.map(component),
          {
            type: 'Footer',
            label: s.button,
            'on-click-action':
              i === last
                ? { name: 'complete', payload: { ...answers, [FORM_ID_KEY]: formId } }
                : { name: 'navigate', next: { type: 'screen', name: screenId(i + 1) }, payload: {} },
          },
        ],
      },
    })),
  })
}

// ------------------------------------------------------------
// Answers
// ------------------------------------------------------------

const MAX_ANSWERS = 200
const MAX_ANSWER_LENGTH = 4000

export interface FormReply {
  token: string | null
  formId: string | null
  raw: Record<string, unknown>
}

/** The `response_json` of an inbound form; null when it can't be read. */
export function parseReply(responseJson: unknown): FormReply | null {
  let raw: unknown = responseJson
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!isObject(raw)) return null
  const id = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return { token: id(raw.flow_token), formId: id(raw[FORM_ID_KEY]), raw }
}

function plain(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.map(plain).filter(Boolean).join(', ')
  return (typeof value === 'object' ? JSON.stringify(value) : String(value)).trim()
}

/** Answers as text, with option titles instead of ids. Blank ones are left out. */
export function readAnswers(
  screens: FormScreen[] | null,
  raw: Record<string, unknown>,
): Record<string, string> {
  const fields = new Map((screens ?? []).flatMap((s) => s.fields).map((f) => [f.key, f]))
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw).slice(0, MAX_ANSWERS)) {
    if (RESERVED.has(key)) continue
    const field = fields.get(key)
    const title = (v: unknown) => field?.options?.[Number(/^o(\d+)$/.exec(String(v))?.[1] ?? -1)] ?? v
    const text = plain(
      field?.options ? (Array.isArray(value) ? value.map(title) : title(value)) : value,
    )
    if (text) out[key.slice(0, 80)] = text.slice(0, MAX_ANSWER_LENGTH)
  }
  return out
}

/** Columns of the answers table, in the order they are asked. */
export function answerColumns(
  screens: FormScreen[] | null,
  answers: Record<string, string>[] = [],
): { key: string; label: string }[] {
  const asked = (screens ?? [])
    .flatMap((s) => s.fields)
    .filter((f) => isQuestion(f.type))
    .map((f) => ({ key: f.key, label: f.label }))
  const known = new Set(asked.map((c) => c.key))
  const extra = [...new Set(answers.flatMap((a) => Object.keys(a)))].filter((k) => !known.has(k))
  return [...asked, ...extra.map((key) => ({ key, label: key.replace(/_/g, ' ') }))]
}

/** What the inbox shows for an answered form. */
export function describeAnswers(
  name: string,
  screens: FormScreen[] | null,
  answers: Record<string, string>,
): string {
  const lines = answerColumns(screens, [answers])
    .filter((c) => answers[c.key])
    .map((c) => `${c.label}: ${answers[c.key]}`)
  return [`📋 ${name}`, ...lines].join('\n')
}
