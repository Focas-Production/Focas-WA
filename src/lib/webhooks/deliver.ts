// ============================================================
// Outbound webhook delivery.
//
// `dispatchWebhookEvent` stores one delivery per endpoint (migration 071) and
// makes the first attempt right away. It never throws — callers fire it from
// the inbound webhook's `after()` block, where a failed delivery must not
// affect the 200 OK returned to Meta.
//
// `deliverDueWebhooks` retries the rest from /api/automations/cron. An event
// reaches an endpoint at least once: a receiver that answers too late gets it
// again, with the same `id` in the body. Pausing an endpoint is decided in SQL
// (`record_webhook_attempt`).
// ============================================================

import { randomUUID } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { decrypt } from '@/lib/whatsapp/encryption';
import { buildSignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import type { WebhookEvent } from '@/lib/webhooks/events';
import { isValidE164, sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils';

/** First attempt: short, because message handling waits for it. */
export const DELIVERY_TIMEOUT_MS = 5000;
/** Retries run in the background and give a slow receiver more time. */
const RETRY_TIMEOUT_MS = 15_000;
/** Same as in claim_webhook_deliveries; longer than any attempt takes. */
const LEASE_MS = 2 * 60_000;

/** Minutes until the next try, by failed attempts so far: about 24 hours. */
const RETRY_MINUTES = [1, 5, 15, 30, 60, 120, 240, 240, 360, 360];
const CONCURRENCY = 20;
/** Leave the rest of a batch for later in time before its lease runs out. */
const BATCH_MS = 60_000;

/** When to try again after `attempts` failures; null = give up. */
export function nextRetryAt(attempts: number, now = Date.now()): string | null {
  const minutes = RETRY_MINUTES[attempts - 1];
  return minutes === undefined
    ? null
    : new Date(now + minutes * 60_000).toISOString();
}

export interface AttemptResult {
  ok: boolean;
  /** HTTP status, null when there was no answer. */
  status: number | null;
  /** Why it failed: http | timeout | connection | blocked_url | secret. */
  error: string | null;
}

interface Target {
  url: string;
  secret: string;
}

interface EndpointRow extends Target {
  id: string;
  is_active: boolean;
  paused_reason?: string | null;
}

/**
 * Adds `phone_e164` ("+917305504500") next to `phone`, whose format varies by
 * event: CRMs such as Bigin store numbers with the "+". Null when the number
 * is hidden, or so short that its country code may be missing.
 */
export function withE164(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  // Tickets carry the number inside `contact`.
  if ('contact' in data) return { ...data, contact: withE164(data.contact) };
  if (!('phone' in data)) return data;
  const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
  const digits = sanitizePhoneForMeta(phone);
  const complete =
    isValidE164(digits) && (phone.startsWith('+') || digits.length >= 11);
  return { ...data, phone_e164: complete ? `+${digits}` : null };
}

export function buildPayload(
  accountId: string,
  event: WebhookEvent,
  data: unknown,
  extra: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    id: randomUUID(),
    event,
    occurred_at: new Date().toISOString(),
    account_id: accountId,
    ...extra,
    data: withE164(data),
  });
}

/**
 * Deliver `event` (+ `data`) to every endpoint of `accountId` subscribed to
 * it. Needs a service-role client. Never throws.
 */
export async function dispatchWebhookEvent(
  db: SupabaseClient,
  accountId: string,
  event: WebhookEvent,
  data: unknown
): Promise<void> {
  try {
    // `*`, so that events still go out before migration 071 is applied.
    const { data: rows, error } = await db
      .from('webhook_endpoints')
      .select('*')
      .eq('account_id', accountId)
      .contains('events', [event]);
    if (error) {
      console.error('[webhooks] endpoint lookup failed:', error.message);
      return;
    }
    // Paused by the system: keep the event. Switched off by a person: don't.
    const endpoints = ((rows ?? []) as EndpointRow[]).filter(
      (e) => e.is_active || e.paused_reason
    );
    if (endpoints.length === 0) return;

    const payload = buildPayload(accountId, event, data);
    await Promise.allSettled(
      endpoints.map(async (endpoint) => {
        const id = randomUUID();
        const { error: saveError } = await db.from('webhook_deliveries').insert({
          id,
          account_id: accountId,
          endpoint_id: endpoint.id,
          event,
          payload,
          status: endpoint.is_active ? 'pending' : 'held',
          attempts: endpoint.is_active ? 1 : 0,
          next_attempt_at: new Date(Date.now() + LEASE_MS).toISOString(),
        });
        // Without a record it can't be retried, but it can still be sent.
        if (saveError) {
          console.error('[webhooks] saving a delivery failed:', saveError.message);
        }
        if (!endpoint.is_active) return;
        const result = await attemptDelivery(endpoint, {
          endpointId: endpoint.id,
          event,
          payload,
          timeoutMs: DELIVERY_TIMEOUT_MS,
        });
        if (!saveError) await recordAttempt(db, id, endpoint.url, 1, result);
      })
    );
  } catch (err) {
    // Never let a delivery problem bubble into the webhook response.
    console.error('[webhooks] dispatch failed:', err);
  }
}

/** One signed POST. Never throws. */
export async function attemptDelivery(
  { url, secret: encrypted }: Target,
  args: {
    endpointId: string;
    event: string;
    payload: string;
    timeoutMs: number;
  }
): Promise<AttemptResult> {
  const failed = (error: string, status: number | null = null) => ({
    ok: false,
    status,
    error,
  });

  let secret: string;
  try {
    secret = decrypt(encrypted);
  } catch {
    console.error('[webhooks] secret decrypt failed for', args.endpointId);
    return failed('secret');
  }
  try {
    // SSRF guard: refuse a host that resolves to a private / loopback /
    // link-local address.
    if (!(await isDeliverableUrl(url))) return failed('blocked_url');

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wacrm-Event': args.event,
        'X-Wacrm-Webhook-Id': args.endpointId,
        // Signed anew each time: receivers reject old timestamps.
        'X-Wacrm-Signature': buildSignatureHeader(
          args.payload,
          secret,
          Math.floor(Date.now() / 1000)
        ),
      },
      body: args.payload,
      // Do NOT follow redirects — a public URL could 3xx-bounce to an
      // internal address, bypassing the SSRF check above. A 3xx is a
      // misconfiguration; treat it as a failure.
      redirect: 'manual',
      signal: AbortSignal.timeout(args.timeoutMs),
    });
    // Free the connection; the answer's body doesn't matter.
    await res.body?.cancel().catch(() => {});
    return res.ok
      ? { ok: true, status: res.status, error: null }
      : failed('http', res.status);
  } catch (err) {
    return failed(
      err instanceof Error && err.name === 'TimeoutError'
        ? 'timeout'
        : 'connection'
    );
  }
}

export async function recordAttempt(
  db: SupabaseClient,
  id: string,
  url: string,
  attempts: number,
  result: AttemptResult,
  { retry = true } = {}
): Promise<void> {
  const { error } = await db.rpc('record_webhook_attempt', {
    p_id: id,
    p_url: url,
    p_ok: result.ok,
    p_status: result.status,
    p_error: result.error,
    p_retry_at:
      result.ok || !retry || result.status === 410
        ? null
        : nextRetryAt(attempts),
  });
  // The lease runs out and the delivery is tried again.
  if (error) console.error('[webhooks] recording failed:', error.message);
}

interface ClaimedDelivery extends Target {
  id: string;
  endpoint_id: string;
  event: string;
  payload: string;
  attempts: number;
}

/** Send what is due, until nothing is left or the time is up. */
export async function deliverDueWebhooks(
  db: SupabaseClient,
  budgetMs = 40_000
): Promise<number> {
  const deadline = Date.now() + budgetMs;
  let sent = 0;
  while (Date.now() < deadline) {
    const { data, error } = await db.rpc('claim_webhook_deliveries', {
      p_healthy: 25,
      p_failing: 5,
    });
    if (error) throw new Error(`claiming webhooks failed: ${error.message}`);
    const queue = [...((data ?? []) as ClaimedDelivery[])];
    if (queue.length === 0) break;
    const batchEnd = Date.now() + BATCH_MS;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let d = queue.shift(); d; d = queue.shift()) {
          if (Date.now() > batchEnd) return;
          const result = await attemptDelivery(d, {
            endpointId: d.endpoint_id,
            event: d.event,
            payload: d.payload,
            timeoutMs: RETRY_TIMEOUT_MS,
          });
          await recordAttempt(db, d.id, d.url, d.attempts, result);
          sent++;
        }
      })
    );
  }
  return sent;
}
