/**
 * POST /api/account/webhooks/deliveries/[deliveryId]/resend — send one event
 * again, also when it had arrived before. Admin+.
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
  { params }: { params: Promise<{ deliveryId: string }> }
) {
  try {
    const ctx = await requireRole('admin');
    const limit = checkRateLimit(
      `admin:webhookResend:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { deliveryId } = await params;
    const db = supabaseAdmin();
    const { data, error } = UUID.test(deliveryId)
      ? await db
          .from('webhook_deliveries')
          .select('payload, is_test, webhook_endpoints(is_active)')
          .eq('id', deliveryId)
          .eq('account_id', ctx.accountId)
          .maybeSingle()
      : { data: null, error: null };
    if (error) throw error;
    if (!data || data.is_test) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }
    const endpoint = data.webhook_endpoints as unknown as {
      is_active: boolean;
    } | null;
    if (!endpoint?.is_active) {
      return NextResponse.json(
        { error: 'Turn the webhook on first' },
        { status: 409 }
      );
    }

    if (data.payload === null) {
      return NextResponse.json(
        { error: 'This event is too old to resend' },
        { status: 409 }
      );
    }

    // Still pending = already on its way; pressing twice sends once.
    const { count, error: updateError } = await db
      .from('webhook_deliveries')
      .update(requeued(), { count: 'exact' })
      .eq('id', deliveryId)
      .neq('status', 'pending')
      .not('payload', 'is', null);
    if (updateError) throw updateError;
    if (count) deliverSoon();
    return NextResponse.json({ queued: count ?? 0 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
