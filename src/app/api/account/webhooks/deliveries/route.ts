/**
 * GET /api/account/webhooks/deliveries — the delivery log, newest first.
 * Admin+ (payloads hold customer messages).
 * Query: endpoint_id, event, status (delivered|failed|pending), limit, cursor,
 * and either days or from / to (timestamps; `to` is exclusive).
 */
import { NextResponse } from 'next/server';

import {
  buildPage,
  keysetFilter,
  parseListParams,
} from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { UUID } from '@/lib/forms/store';
import { isWebhookEvent } from '@/lib/webhooks/events';

const DAY = 86_400_000;
const STATUSES: Record<string, string[]> = {
  delivered: ['delivered'],
  failed: ['failed', 'held'],
  pending: ['pending'],
};

export async function GET(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const { limit, cursor } = parseListParams(request);
    const query = new URL(request.url).searchParams;
    const endpointId = query.get('endpoint_id');
    const event = query.get('event');
    const status = query.get('status');
    const days = Number(query.get('days') ?? 7);
    const from = query.get('from');
    const to = query.get('to');
    const custom = Boolean(from || to);
    // The log goes back a year; anything beyond is the same as its edge.
    const now = Date.now();
    const edge = (value: string) =>
      Math.min(Math.max(Date.parse(value), now - 366 * DAY), now + DAY);
    const start = custom
      ? from
        ? edge(from)
        : now - 366 * DAY
      : now - days * DAY;
    const end = to ? edge(to) : null;
    if (
      (endpointId && !UUID.test(endpointId)) ||
      (event && !isWebhookEvent(event)) ||
      (status && !Object.hasOwn(STATUSES, status)) ||
      !(days > 0 && days <= 365) ||
      Number.isNaN(start) ||
      Number.isNaN(end)
    ) {
      return NextResponse.json({ error: 'Invalid filter' }, { status: 400 });
    }

    let q = ctx.supabase
      .from('webhook_deliveries')
      .select(
        'id, endpoint_id, event, payload, is_test, status, attempts, next_attempt_at, response_status, error, last_attempt_at, created_at, webhook_endpoints(url)'
      )
      .eq('account_id', ctx.accountId)
      .gte('created_at', new Date(start).toISOString())
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    if (end !== null) q = q.lt('created_at', new Date(end).toISOString());
    if (endpointId) q = q.eq('endpoint_id', endpointId);
    if (event) q = q.eq('event', event);
    if (status) q = q.in('status', STATUSES[status]);
    const older = keysetFilter(cursor);
    if (older) q = q.or(older);

    const { data, error } = await q;
    if (error) throw error;
    const { items, nextCursor } = buildPage(data ?? [], limit);
    return NextResponse.json({
      deliveries: items.map(({ webhook_endpoints: endpoint, ...row }) => ({
        ...row,
        url: (endpoint as unknown as { url: string } | null)?.url ?? '',
      })),
      next_cursor: nextCursor,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
