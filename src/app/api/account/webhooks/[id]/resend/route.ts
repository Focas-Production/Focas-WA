/**
 * POST /api/account/webhooks/[id]/resend — queue every event this endpoint
 * never got: the failed ones and those kept while it was paused. Admin+.
 */
import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID } from '@/lib/forms/store';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { deliverSoon, requeued } from '@/lib/webhooks/resend';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireRole('admin');
    const limit = checkRateLimit(
      `admin:webhookResend:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const db = supabaseAdmin();
    const { data: endpoint, error } = UUID.test(id)
      ? await db
          .from('webhook_endpoints')
          .select('is_active')
          .eq('id', id)
          .eq('account_id', ctx.accountId)
          .maybeSingle()
      : { data: null, error: null };
    if (error) throw error;
    if (!endpoint) {
      return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
    }
    if (!endpoint.is_active) {
      return NextResponse.json(
        { error: 'Turn the webhook on first' },
        { status: 409 }
      );
    }

    const { count, error: updateError } = await db
      .from('webhook_deliveries')
      .update(requeued(), { count: 'exact' })
      .eq('endpoint_id', id)
      .in('status', ['failed', 'held'])
      .eq('is_test', false)
      // Older events no longer have one (migration 073).
      .not('payload', 'is', null);
    if (updateError) throw updateError;
    if (count) deliverSoon();
    return NextResponse.json({ queued: count ?? 0 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
