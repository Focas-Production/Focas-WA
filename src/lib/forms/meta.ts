/** Meta's Flows API: https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi */

import { MetaApiError, META_API_BASE } from '@/lib/whatsapp/meta-api'
import type { FormCategory } from './definition'

const TIMEOUT_MS = 30_000

interface Reply {
  id?: string
  success?: boolean
  validation_errors?: { message?: string; error?: string; pointers?: { path?: string }[] }[]
  data?: unknown[]
  paging?: { cursors?: { after?: string }; next?: string }
  error?: { message?: string; code?: number; error_user_title?: string; error_user_msg?: string }
}

async function call(token: string, path: string, init: RequestInit = {}): Promise<Reply> {
  const res = await fetch(`${META_API_BASE}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const json = (await res.json().catch(() => ({}))) as Reply
  if (!res.ok || json.error) {
    const e = json.error
    // The user message says what is wrong; the plain one often just "Invalid parameter".
    throw new MetaApiError(
      [e?.error_user_title, e?.error_user_msg].filter(Boolean).join(': ') ||
        e?.message ||
        `Meta API error: ${res.status}`,
      res.status,
      e?.code,
    )
  }
  return json
}

const post = (token: string, path: string, body: object = {}) =>
  call(token, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

function refuseInvalid(reply: Reply) {
  const errors = reply.validation_errors ?? []
  if (errors.length === 0) return
  const text = errors
    .slice(0, 3)
    .map((e) => [e.pointers?.[0]?.path, e.message ?? e.error].filter(Boolean).join(': '))
    .join(' ')
  throw new MetaApiError(`WhatsApp refused the form. ${text}`, 422)
}

export async function createMetaForm(
  token: string,
  wabaId: string,
  form: { name: string; category: FormCategory },
): Promise<string> {
  const { id } = await post(token, `${wabaId}/flows`, {
    name: form.name,
    categories: [form.category],
  })
  if (!id) throw new Error('WhatsApp created the form but returned no id.')
  return String(id)
}

export async function updateMetaForm(
  token: string,
  flowId: string,
  form: { name: string; category: FormCategory; json: string },
): Promise<void> {
  await post(token, flowId, { name: form.name, categories: [form.category] })
  const data = new FormData()
  data.set('name', 'flow.json')
  data.set('asset_type', 'FLOW_JSON')
  data.set('file', new Blob([form.json], { type: 'application/json' }), 'flow.json')
  refuseInvalid(await call(token, `${flowId}/assets`, { method: 'POST', body: data }))
}

export const publishMetaForm = (token: string, flowId: string) => post(token, `${flowId}/publish`)
export const retireMetaForm = (token: string, flowId: string) => post(token, `${flowId}/deprecate`)
export const deleteMetaForm = (token: string, flowId: string) =>
  call(token, flowId, { method: 'DELETE' })

export interface MetaForm {
  id: string
  name: string
  status: string
  categories?: string[]
  endpoint_uri?: string
}

export async function listMetaForms(token: string, wabaId: string): Promise<MetaForm[]> {
  const all: MetaForm[] = []
  let after: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ fields: 'id,name,status,categories,endpoint_uri', limit: '100' })
    if (after) query.set('after', after)
    const reply = await call(token, `${wabaId}/flows?${query}`)
    all.push(...((reply.data ?? []) as MetaForm[]))
    after = reply.paging?.next ? reply.paging.cursors?.after : undefined
    if (!after) break
  }
  return all
}
