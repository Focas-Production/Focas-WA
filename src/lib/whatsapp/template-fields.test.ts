import { describe, expect, it } from 'vitest'
import type { MessageTemplate } from '@/types'
import { buildSendComponents } from './template-send-builder'
import { resolveStoredValues, templateValueKeys, templateValueLabel } from './template-fields'

const tpl = (over: Partial<MessageTemplate>): MessageTemplate => ({
  id: 't', user_id: 'u', name: 'x', category: 'Marketing', body_text: 'Hi', created_at: '', ...over,
})
const send = (t: MessageTemplate, v: Record<string, string>) => buildSendComponents(t, resolveStoredValues(t, v))

describe('template values', () => {
  const full = tpl({
    header_type: 'text', header_content: 'For {{name}}', body_text: '{{name}}: batch {{batch}}',
    buttons: [{ type: 'QUICK_REPLY', text: 'Ok' }, { type: 'URL', text: 'Pay', url: 'https://x.test/{{1}}' }, { type: 'URL', text: 'Site', url: 'https://x.test' }],
  })
  it('lists header, body and changing link once each', () => {
    expect(templateValueKeys(full).sort()).toEqual(['batch', 'button.1', 'name'])
    expect(templateValueLabel(full, 'button.1')).toBe('Pay')
    expect(templateValueLabel(undefined, 'name')).toBe('{{name}}')
  })
  it('sends each value where it belongs', () => {
    const json = JSON.stringify(send(full, { batch: 'May', name: 'Asha', 'button.1': 'inv-7', old: 'gone' }))
    expect(json).toContain('"parameter_name":"name"')
    expect(json).toContain('inv-7')
    expect(json).not.toContain('gone')
  })
  it('keeps {{10}} after {{2}}', () => {
    const t = tpl({ body_text: Array.from({ length: 10 }, (_, i) => `{{${i + 1}}}`).join(' ') })
    const values = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), `v${i + 1}`]))
    const body = send(t, values).find((c) => c.type === 'body')!
    expect(body.parameters.map((p) => (p as { text: string }).text)).toEqual(Array.from({ length: 10 }, (_, i) => `v${i + 1}`))
  })
  it('adds the image a template was approved with', () => {
    const t = tpl({ header_type: 'image', header_media_url: 'https://x.test/a.png' })
    expect(JSON.stringify(send(t, {}))).toContain('https://x.test/a.png')
  })
  it('names a missing value before anything is sent', () => {
    expect(() => send(full, { name: 'Asha', 'button.1': 'x' })).toThrow(/batch/)
    expect(() => send(full, { name: 'Asha', batch: ' ', 'button.1': 'x' })).toThrow(/batch/)
  })
})
