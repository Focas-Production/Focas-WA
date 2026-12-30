/**
 * Meta WhatsApp Cloud API — Calling endpoints.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/
 */
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { isBsuid, recipientField } from '@/lib/whatsapp/recipient'

const META_API_BASE = 'https://graph.facebook.com/v21.0'
/** Someone is waiting on the line, so fail fast. */
const TIMEOUT_MS = 10_000

export interface MetaCredentials {
  phoneNumberId: string
  accessToken: string
}

async function request<T>(
  path: string,
  accessToken: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${META_API_BASE}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const error = (data as { error?: { message?: string; code?: number } } | null)?.error
    throw new MetaApiError(
      error?.message ?? `Meta API error: ${res.status}`,
      res.status,
      error?.code,
    )
  }
  return data as T
}

/** Meta's calling error codes, in words an agent or admin can act on. */
const ERROR_HINTS: Record<number, string> = {
  138000: 'Calling is not enabled for this number on WhatsApp.',
  138001: "This customer can't receive WhatsApp calls. Their app may be out of date.",
  138003: 'There is already a call in progress with this customer.',
  138005: 'Too many calls in a short time. Wait a moment and try again.',
  138006: 'This customer has not allowed calls yet. Send a call permission request first.',
  138009:
    'Request limit reached: WhatsApp allows 1 call permission request per day and 2 per week for each customer.',
  138012: 'The WhatsApp call limit for the last 24 hours has been reached.',
  138013: "WhatsApp doesn't allow outgoing calls from this business number's country.",
  138014: 'WhatsApp has temporarily disabled calling on this number because of low call quality.',
  138015:
    'Meta requires a messaging limit of at least 2,000 customers per 24 hours before calling can be turned on.',
  138017: 'This customer has already allowed calls. You can call now.',
  138018:
    'Subscribe to the "calls" webhook field first: Meta App Dashboard → WhatsApp → Configuration → Webhook fields.',
  131044: 'Add a valid payment method in Meta Business settings to make calls.',
}

export function callingErrorMessage(err: unknown): string {
  if (err instanceof MetaApiError) {
    return (err.code && ERROR_HINTS[err.code]) || err.message
  }
  if (err instanceof Error && err.name === 'TimeoutError') {
    return 'WhatsApp took too long to respond. Try again.'
  }
  return err instanceof Error ? err.message : 'WhatsApp request failed'
}

export type MetaCallAction = 'pre_accept' | 'accept' | 'reject' | 'terminate'

/** `sdp` (our WebRTC answer) is required for pre_accept and accept. */
export async function sendCallAction(
  args: MetaCredentials & { waCallId: string; action: MetaCallAction; sdp?: string },
): Promise<void> {
  await request(`${args.phoneNumberId}/calls`, args.accessToken, {
    messaging_product: 'whatsapp',
    call_id: args.waCallId,
    action: args.action,
    ...(args.sdp ? { session: { sdp_type: 'answer', sdp: args.sdp } } : {}),
  })
}

/** Ring a customer. `reference` is echoed back in Meta's webhooks. */
export async function connectCall(
  args: MetaCredentials & { to: string; offerSdp: string; reference: string },
): Promise<string> {
  const data = await request<{ calls?: Array<{ id?: string }> }>(
    `${args.phoneNumberId}/calls`,
    args.accessToken,
    {
      messaging_product: 'whatsapp',
      ...recipientField(args.to),
      action: 'connect',
      session: { sdp_type: 'offer', sdp: args.offerSdp },
      biz_opaque_callback_data: args.reference,
    },
  )
  const id = data?.calls?.[0]?.id
  if (!id) throw new Error('WhatsApp did not return a call id')
  return id
}

/**
 * Turn calling on or off for the number on Meta's side. Customers who
 * call us are also asked to allow calls back.
 */
export async function setCallingEnabled(
  args: MetaCredentials & { enabled: boolean },
): Promise<void> {
  await request(`${args.phoneNumberId}/settings`, args.accessToken, {
    calling: args.enabled
      ? {
          status: 'ENABLED',
          call_icon_visibility: 'DEFAULT',
          callback_permission_status: 'ENABLED',
        }
      : { status: 'DISABLED' },
  })
}

export interface CallPermission {
  status: 'no_permission' | 'temporary' | 'permanent'
  /** When a temporary permission ends (ISO). */
  expiresAt: string | null
  canCall: boolean
  canRequest: boolean
}

/** Has this customer allowed us to call? Meta is the source of truth. */
export async function getCallPermission(
  args: MetaCredentials & { to: string },
): Promise<CallPermission> {
  const data = await request<{
    permission?: { status?: string; expiration_time?: number; expiration?: number }
    actions?: Array<{ action_name?: string; can_perform_action?: boolean }>
  }>(
    `${args.phoneNumberId}/call_permissions?${isBsuid(args.to) ? 'recipient' : 'user_wa_id'}=${encodeURIComponent(args.to)}`,
    args.accessToken,
  )
  const raw = data?.permission?.status
  const status = raw === 'temporary' || raw === 'permanent' ? raw : 'no_permission'
  // Meta's docs name this field both ways.
  const expiry = Number(data?.permission?.expiration_time ?? data?.permission?.expiration)
  const allowed = (name: string) =>
    data?.actions?.find((a) => a.action_name === name)?.can_perform_action !== false
  return {
    status,
    expiresAt:
      status === 'temporary' && expiry > 0 ? new Date(expiry * 1000).toISOString() : null,
    canCall: status !== 'no_permission' && allowed('start_call'),
    canRequest: status !== 'permanent' && allowed('send_call_permission_request'),
  }
}

/** Free-form request; only delivered inside the 24-hour window. */
export async function sendCallPermissionRequest(
  args: MetaCredentials & { to: string; body: string },
): Promise<string> {
  const data = await request<{ messages: Array<{ id: string }> }>(
    `${args.phoneNumberId}/messages`,
    args.accessToken,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...recipientField(args.to),
      type: 'interactive',
      interactive: {
        type: 'call_permission_request',
        action: { name: 'call_permission_request' },
        body: { text: args.body },
      },
    },
  )
  return data.messages[0].id
}

// ------------------------------------------------------------
// The approved template that asks for permission outside the window.
// One fixed template per WhatsApp account, created from Settings.
// ------------------------------------------------------------

export const PERMISSION_TEMPLATE = {
  name: 'call_permission_request',
  language: 'en',
  body: 'Hello, our team would like to call you on WhatsApp about your enquiry. Please tap below to allow calls from us.',
} as const

export interface PermissionTemplate {
  /** Meta's status, e.g. APPROVED / PENDING / REJECTED. */
  status: string
  category: 'marketing' | 'utility'
}

export async function getPermissionTemplate(
  wabaId: string,
  accessToken: string,
): Promise<PermissionTemplate | null> {
  const data = await request<{
    data?: Array<{ name: string; language: string; status: string; category: string }>
  }>(
    `${wabaId}/message_templates?name=${PERMISSION_TEMPLATE.name}&fields=name,language,status,category&limit=50`,
    accessToken,
  )
  // Meta's `name` filter also matches partial names.
  const row = data?.data?.find(
    (t) => t.name === PERMISSION_TEMPLATE.name && t.language === PERMISSION_TEMPLATE.language,
  )
  if (!row) return null
  return {
    status: row.status,
    category: row.category?.toUpperCase() === 'UTILITY' ? 'utility' : 'marketing',
  }
}

export async function createPermissionTemplate(
  wabaId: string,
  accessToken: string,
): Promise<void> {
  await request(`${wabaId}/message_templates`, accessToken, {
    name: PERMISSION_TEMPLATE.name,
    language: PERMISSION_TEMPLATE.language,
    category: 'UTILITY',
    components: [
      { type: 'BODY', text: PERMISSION_TEMPLATE.body },
      { type: 'call_permission_request' },
    ],
  })
}

export async function sendPermissionTemplate(
  args: MetaCredentials & { to: string },
): Promise<string> {
  const data = await request<{ messages: Array<{ id: string }> }>(
    `${args.phoneNumberId}/messages`,
    args.accessToken,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...recipientField(args.to),
      type: 'template',
      template: {
        name: PERMISSION_TEMPLATE.name,
        language: { code: PERMISSION_TEMPLATE.language },
      },
    },
  )
  return data.messages[0].id
}
