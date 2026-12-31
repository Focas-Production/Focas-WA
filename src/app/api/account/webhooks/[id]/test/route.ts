/**
 * POST /api/account/webhooks/[id]/test — send a made-up event now and report
 * how it went. Admin+. Body: { "event"?: one the endpoint subscribes to }.
 *
 * Works on a paused endpoint too, to check a fix. It is logged, but never
 * retried and never counted as a failure of the endpoint.
 */
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID } from '@/lib/forms/store';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  attemptDelivery,
  buildPayload,
  recordAttempt,
} from '@/lib/webhooks/deliver';
import { isWebhookEvent } from '@/lib/webhooks/events';
import { sampleEventData } from '@/lib/webhooks/samples';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireRole('admin');
    const limit = checkRateLimit(
      `admin:webhookTest:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const body = (await request.json().catch(() => null)) as {
      event?: unknown;
    } | null;

    const db = supabaseAdmin();
    const { data: endpoint, error } = UUID.test(id)
      ? await db
          .from('webhook_endpoints')
          .select('id, url, secret, events')
          .eq('id', id)
          .eq('account_id', ctx.accountId)
          .maybeSingle()
      : { data: null, error: null };
    if (error) throw error;
    if (!endpoint) {
      return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
    }
    const event = body?.event ?? endpoint.events[0];
    if (!isWebhookEvent(event) || !endpoint.events.includes(event)) {
      return NextResponse.json(
        { error: 'This webhook does not receive that event' },
        { status: 400 }
      );
    }

    const deliveryId = randomUUID();
    const payload = buildPayload(ctx.accountId, event, sampleEventData(event), {
      test: true,
    });
    const { error: saveError } = await db.from('webhook_deliveries').insert({
      id: deliveryId,
      account_id: ctx.accountId,
      endpoint_id: endpoint.id,
      event,
      payload,
      is_test: true,
      attempts: 1,
    });
    if (saveError) throw saveError;

    const result = await attemptDelivery(endpoint, {
      endpointId: endpoint.id,
      event,
      payload,
      timeoutMs: 15_000,
    });
    await recordAttempt(db, deliveryId, endpoint.url, 1, result, {
      retry: false,
    });
    return NextResponse.json({ result });
  } catch (err) {
    return toErrorResponse(err);
  }
}
