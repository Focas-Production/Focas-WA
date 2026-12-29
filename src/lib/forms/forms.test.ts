import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerColumns, describeAnswers, formProblems, normalizeScreens, parseReply, readAnswers,
  toFlowJson, type FieldType, type FormScreen,
} from './definition'
import { collectUtm, parseUtm } from '@/lib/flows/utm'
import { catalogMessage, catalogProblems, parseCatalog } from '@/lib/whatsapp/catalog'
import { columnLetter, parseKeyFile, runSheetStep } from '@/lib/google/sheets'
import { spreadsheetId } from '@/lib/google/spreadsheet-id'

const f = (type: FieldType, label: string, extra = {}) => ({ type, label, ...extra })
const screens = normalizeScreens([
  { title: 'You', button: 'Next', fields: [f('heading', 'Hello'), f('text', 'Full name', { required: true, help: 'As on ID' }), f('email', 'E-mail')] },
  { title: 'Course', button: 'Send', fields: [f('radio', 'Course', { options: ['CA', 'CMA'] }), f('checkbox', 'Days', { options: ['Mon', 'Tue', 'Wed'] }), f('consent', 'Contact me')] },
])

describe('building a form', () => {
  it('names answers after their question, uniquely', () => {
    const s = normalizeScreens([{ title: 'a', button: 'b', fields: [f('text', 'Name'), f('text', 'name!'), f('text', 'பெயர்'), f('text', '2nd phone'), f('text', 'Flow token'), f('note', 'x')] }])
    expect(s[0].fields.map((x) => x.key)).toEqual(['name', 'name_2', 'question', 'nd_phone', 'question_2', ''])
  })
  it.each([null, 'x', [null, 5], [{ fields: [{ type: 'evil' }, 3] }]])('survives junk: %j', (v) => {
    expect(() => formProblems(normalizeScreens(v))).not.toThrow()
  })
  it('finds nothing wrong with a complete form', () => expect(formProblems(screens)).toEqual([]))
  const one = (fields: object[]): FormScreen[] => normalizeScreens([{ title: 'T', button: 'B', fields }])
  it.each([
    ['noScreens', []],
    ['title', normalizeScreens([{ button: 'B', fields: [f('text', 'A')] }])],
    ['empty', normalizeScreens([{ title: 'T', button: 'B', fields: [] }])],
    ['noQuestions', one([f('note', 'Just text')])],
    ['label', one([f('text', ' ')])],
    ['labelLong', one([f('text', 'x'.repeat(21))])],
    ['options', one([f('radio', 'A')])],
    ['optionBlank', one([f('radio', 'A', { options: ['a', ''] })])],
    ['optionLong', one([f('radio', 'A', { options: ['a'.repeat(31)] })])],
    ['optionTwice', one([f('radio', 'A', { options: ['Yes', 'yes '] })])],
    ['symbols', one([f('text', '${data.x}')])],
  ])('reports %s', (code, s) => expect(formProblems(s as FormScreen[]).map((p) => p.code)).toContain(code))
  it('writes Flow JSON that carries every answer to the end', () => {
    const json = JSON.parse(toFlowJson(screens, 'form-1'))
    expect(json.screens.map((s: { id: string }) => s.id)).toEqual(['SCREEN_A', 'SCREEN_B'])
    expect(json.screens[0].terminal).toBeUndefined()
    expect(json.screens[1]).toMatchObject({ terminal: true, success: true })
    const [first, last] = json.screens.map((s: { layout: { children: { [k: string]: unknown }[] } }) => s.layout.children.at(-1)!['on-click-action'])
    expect(first).toEqual({ name: 'navigate', next: { type: 'screen', name: 'SCREEN_B' }, payload: {} })
    expect(last).toEqual({ name: 'complete', payload: {
      full_name: '${screen.SCREEN_A.form.full_name}', e_mail: '${screen.SCREEN_A.form.e_mail}',
      course: '${form.course}', days: '${form.days}', contact_me: '${form.contact_me}', form_id: 'form-1',
    } })
    expect(json.screens[0].layout.children[1]).toEqual({ type: 'TextInput', name: 'full_name', label: 'Full name', required: true, 'helper-text': 'As on ID', 'input-type': 'text' })
  })
})

describe('answers', () => {
  const raw = { flow_token: 't', form_id: 'x', full_name: ' Asha ', e_mail: '', course: 'o1', days: ['o0', 'o2'], contact_me: true }
  it('turns ids into titles and leaves blanks out', () => {
    expect(readAnswers(screens, raw)).toEqual({ full_name: 'Asha', course: 'CMA', days: 'Mon, Wed', contact_me: 'Yes' })
  })
  it('keeps an unknown option and a typed "o1" as they are', () => {
    expect(readAnswers(screens, { course: 'o9', full_name: 'o1' })).toEqual({ course: 'o9', full_name: 'o1' })
  })
  it('reads forms made elsewhere', () => {
    const a = readAnswers(null, { flow_token: 't', screen_0_Name_0: 'A', n: 3, o: { a: 1 } })
    expect(a).toEqual({ screen_0_Name_0: 'A', n: '3', o: '{"a":1}' })
    expect(answerColumns(null, [a]).map((c) => c.label)).toEqual(['screen 0 Name 0', 'n', 'o'])
  })
  it('shows them in the order asked', () => {
    expect(describeAnswers('Enquiry', screens, readAnswers(screens, raw))).toBe('📋 Enquiry\nFull name: Asha\nCourse: CMA\nDays: Mon, Wed\nContact me: Yes')
  })
  it.each(['{', '[]', '3', undefined])('refuses an unreadable reply: %j', (v) => expect(parseReply(v)).toBeNull())
})

describe('UTM values', () => {
  it('reads links and plain text', () => {
    expect(parseUtm('https://x.in/?utm_source=google&utm_campaign=new+batch%21#a')).toEqual({ utm_source: 'google', utm_campaign: 'new batch!' })
    expect(parseUtm('Hi! UTM_Source: poster utm_evil=1 utm_term=50%')).toEqual({ utm_source: 'poster', utm_term: '50%' })
  })
  it('finds nothing in an ordinary chat', () => expect(collectUtm(['hello'], null)).toEqual({}))
  it('lets the latest message win', () => {
    expect(collectUtm(['utm_source=a', 'utm_source=b'], { source_id: '9', source_url: 'https://f.b/?utm_source=ad' })).toMatchObject({ utm_source: 'b', ad_id: '9' })
  })
})

describe('catalog messages', () => {
  const p = (config: object) => catalogProblems(config as Record<string, unknown>).map((x) => x.field)
  it('checks what WhatsApp would refuse', () => {
    expect(p({ mode: 'catalog', text: 'Hi' })).toEqual([])
    expect(p({ mode: 'catalog', text: '' })).toEqual(['text'])
    expect(p({ mode: 'products', text: 'Hi', products: [] })).toEqual(['products'])
    expect(p({ mode: 'products', text: 'Hi', products: ['a'] })).toEqual([])
    expect(p({ mode: 'products', text: 'Hi', products: ['a', 'b'] })).toEqual(['header_text'])
    expect(p({ mode: 'products', text: 'Hi', header_text: 'H', products: Array.from({ length: 31 }, (_, i) => `p${i}`) })).toEqual(['products'])
  })
  it('uses the right kind of message', () => {
    const m = (c: object) => catalogMessage(parseCatalog(c as Record<string, unknown>), '77')
    expect(m({ text: 'Hi' })).toEqual({ type: 'catalog_message', body: { text: 'Hi' }, action: { name: 'catalog_message' } })
    expect(m({ mode: 'products', text: 'Hi', products: ['a', 'a'] })).toMatchObject({ type: 'product', action: { catalog_id: '77', product_retailer_id: 'a' } })
    expect(m({ mode: 'products', text: 'Hi', header_text: 'Books for the final exam', products: ['a', 'b'] })).toMatchObject({
      type: 'product_list', action: { sections: [{ title: 'Books for the final exam', product_items: [{ product_retailer_id: 'a' }, { product_retailer_id: 'b' }] }] },
    })
  })
})

describe('Google Sheets', () => {
  const ID = 'abcdefghijklmnopqrstuvwxyz'
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const key = { client_email: 'bot@p.iam.gserviceaccount.com', private_key: privateKey }
  let calls: { url: string; body: unknown }[]
  let sheet: string[][]
  let refuse = 0
  beforeEach(() => {
    calls = []
    refuse = 0
    sheet = [['Name', 'Phone', 'Fee'], ['A', '+911', '10'], ['B', '+912', '20']]
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = decodeURIComponent(String(input))
      if (url.includes('oauth2')) return Response.json({ access_token: 'tok', expires_in: 3600 })
      calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : null })
      if (refuse) return Response.json({}, { status: refuse })
      if (init?.method === 'POST') return Response.json({})
      const col = /!([A-Z])2:/.exec(url)?.[1]
      const row = /!(\d+):\1/.exec(url)?.[1]
      return Response.json({ values: col ? [sheet.slice(1).map((r) => r[col.charCodeAt(0) - 65])] : [sheet[Number(row) - 1]] })
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  const base = { spreadsheet: ID, sheet: "Tom's" }

  it('adds a row in the order of the headings, as plain text', async () => {
    await runSheetStep(key, { ...base, operation: 'append', values: [{ column: 'fee', value: '=1+1' }, { column: 'Name', value: 'C' }] })
    expect(calls.at(-1)).toMatchObject({ body: { values: [['C', '', '=1+1']] } })
    expect(calls.at(-1)!.url).toContain("'Tom''s'!A1:append?valueInputOption=RAW")
  })
  it('finds a row and keeps chosen values', async () => {
    expect(await runSheetStep(key, { ...base, operation: 'find', match_column: 'Phone', match_value: ' +912 ', save: [{ column: 'Fee', var_key: 'fee' }] })).toEqual({ fee: '20' })
  })
  it('updates only the named cells of the row', async () => {
    await runSheetStep(key, { ...base, operation: 'update', match_column: 'Phone', match_value: '+912', values: [{ column: 'Fee', value: '0' }] })
    expect(calls.at(-1)!.body).toMatchObject({ data: [{ range: "'Tom''s'!C3", values: [['0']] }] })
  })
  it.each([
    [{ operation: 'find', match_column: 'Phone', match_value: '+919' }, /no row has/],
    [{ operation: 'find', match_column: 'Phone', match_value: ' ' }, /nothing to look for/],
    [{ operation: 'find', match_column: 'Nope', match_value: 'x' }, /no column called "Nope"/],
    [{ operation: 'append', values: [{ column: '', value: 'x' }] }, /no column/],
    [{ operation: 'append', spreadsheet: 'https://evil.com/d/' + ID }, /address is not valid/],
  ])('says what is wrong: %j', async (step, error) => {
    await expect(runSheetStep(key, { ...base, ...step } as never)).rejects.toThrow(error)
  })
  it('explains that the sheet has to be shared', async () => {
    refuse = 403
    await expect(runSheetStep(key, { ...base, operation: 'append', values: [] })).rejects.toThrow('share the sheet with bot@p.iam')
  })
  it('accepts only service account keys and sheet addresses', () => {
    expect(parseKeyFile(JSON.stringify({ type: 'service_account', ...key, token_uri: 'https://evil' }))).toEqual(key)
    for (const bad of ['', '{}', JSON.stringify({ type: 'authorized_user', ...key }), JSON.stringify({ type: 'service_account', ...key, client_email: 'a@evil.com' })]) expect(parseKeyFile(bad)).toBeNull()
    expect(spreadsheetId(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`)).toBe(ID)
    expect(spreadsheetId('../x')).toBeNull()
    expect([0, 25, 26, 701, 702].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA'])
  })
})
