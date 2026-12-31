/**
 * GET /api/account/api-sends — template messages requested through the public
 * API, newest first. Any member, like campaigns.
 * Query: status (sent|delivered|read|failed), api_key_id, page, limit.
 */
import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { UUID } from '@/lib/forms/store';
import { PAST_END, pageParams } from '@/lib/pagination';
import { isBsuid } from '@/lib/whatsapp/recipient';

const STATUSES = ['sent', 'delivered', 'read', 'failed'];

export async function GET(request: Request) {
  try {
    const { accountId } = await getCurrentAccount();
    const query = new URL(request.url).searchParams;
    const { range } = pageParams(query);
    const status = query.get('status');
    const apiKeyId = query.get('api_key_id');
    if (
      (status && !STATUSES.includes(status)) ||
      (apiKeyId && !UUID.test(apiKeyId))
    ) {
      return NextResponse.json({ error: 'Invalid filter' }, { status: 400 });
    }

    let q = supabaseAdmin()
      .from('api_send_log')
      .select(
        'id, api_key_id, template_name, created_at, status, error, message_text, recipient, contact_name, phone, wa_user_id',
        { count: 'exact' }
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(...range);
    if (status) q = q.eq('status', status);
    if (apiKeyId) q = q.eq('api_key_id', apiKeyId);

    const { data, count, error } = await q;
    if (error && error.code !== PAST_END) throw error;
    return NextResponse.json({
      sends: (data ?? []).map(({ recipient, phone, wa_user_id, ...row }) => ({
        ...row,
        // Refused before a contact was found: show what the caller sent.
        phone: phone || (isBsuid(recipient) ? null : recipient),
        bsuid: wa_user_id || (isBsuid(recipient) ? recipient : null),
      })),
      total: count ?? 0,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
