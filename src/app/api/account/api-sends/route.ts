/**
 * GET /api/account/api-sends — template messages requested through the public
 * API, newest first. Any member, like campaigns.
 * Query: status (sent|delivered|read|failed), api_key_id, limit, cursor.
 */
import { NextResponse } from 'next/server';

import {
  buildPage,
  keysetFilter,
  parseListParams,
} from '@/lib/api/v1/pagination';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { UUID } from '@/lib/forms/store';
import { isBsuid } from '@/lib/whatsapp/recipient';

const STATUSES = ['sent', 'delivered', 'read', 'failed'];

export async function GET(request: Request) {
  try {
    const { accountId } = await getCurrentAccount();
    const { limit, cursor } = parseListParams(request);
    const query = new URL(request.url).searchParams;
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
        'id, api_key_id, template_name, created_at, status, error, message_text, recipient, contact_name, phone, wa_user_id'
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    if (status) q = q.eq('status', status);
    if (apiKeyId) q = q.eq('api_key_id', apiKeyId);
    const older = keysetFilter(cursor);
    if (older) q = q.or(older);

    const { data, error } = await q;
    if (error) throw error;
    const { items, nextCursor } = buildPage(data ?? [], limit);
    return NextResponse.json({
      sends: items.map(({ recipient, phone, wa_user_id, ...row }) => ({
        ...row,
        // Refused before a contact was found: show what the caller sent.
        phone: phone || (isBsuid(recipient) ? null : recipient),
        bsuid: wa_user_id || (isBsuid(recipient) ? recipient : null),
      })),
      next_cursor: nextCursor,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
