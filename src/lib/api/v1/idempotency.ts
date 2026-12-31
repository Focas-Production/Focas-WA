/**
 * Safe retries for the public API. A caller that sends an `Idempotency-Key`
 * header can repeat the request: the work is done once and the first answer
 * is returned again for 24 hours.
 *
 * When in doubt this refuses rather than sending twice: a request that never
 * finished keeps its key, and so does one that failed with a 5xx, because a
 * message may already have gone out. A 4xx did nothing, so its key is free.
 */
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';

import type { ApiKeyContext } from '@/lib/auth/api-context';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { fail, toApiErrorResponse } from './respond';

const TABLE = 'api_idempotency_keys';
const KEEP_MS = 24 * 60 * 60 * 1000;
const VALID_KEY = /^[\x21-\x7e]{1,255}$/;

export async function withIdempotency(
  request: Request,
  { supabase, keyId }: Pick<ApiKeyContext, 'supabase' | 'keyId'>,
  handle: () => Promise<NextResponse>
): Promise<NextResponse> {
  const header = request.headers.get('idempotency-key');
  if (header === null) return handle();
  const key = header.trim();
  if (!VALID_KEY.test(key)) {
    return fail(
      'bad_request',
      "'Idempotency-Key' must be 1 to 255 characters without spaces",
      400
    );
  }

  const hash = createHash('sha256')
    .update(`${request.method} ${new URL(request.url).pathname}\n`)
    .update(await request.clone().text())
    .digest('hex');

  await supabase
    .from(TABLE)
    .delete()
    .eq('api_key_id', keyId)
    .lt('created_at', new Date(Date.now() - KEEP_MS).toISOString());

  // The primary key lets exactly one of several simultaneous requests in.
  const { error } = await supabase
    .from(TABLE)
    .insert({ api_key_id: keyId, key, request_hash: hash });
  if (error) {
    if (isUniqueViolation(error)) return replay();
    console.error('[api/v1/idempotency] claim failed:', error.message);
    return unavailable();
  }

  const response = await handle().catch(toApiErrorResponse);
  const row = supabase.from(TABLE);
  const { error: saveError } =
    response.status >= 400 && response.status < 500
      ? await row.delete().eq('api_key_id', keyId).eq('key', key)
      : await row
          .update({
            status: response.status,
            response: await response.clone().json(),
          })
          .eq('api_key_id', keyId)
          .eq('key', key);
  if (saveError) {
    console.error('[api/v1/idempotency] save failed:', saveError.message);
  }
  return response;

  async function replay(): Promise<NextResponse> {
    const { data, error: readError } = await supabase
      .from(TABLE)
      .select('request_hash, status, response')
      .eq('api_key_id', keyId)
      .eq('key', key)
      .maybeSingle();
    if (readError) {
      console.error('[api/v1/idempotency] read failed:', readError.message);
      return unavailable();
    }
    if (data && data.request_hash !== hash) {
      return fail(
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different request. Use a new key for each action.',
        422
      );
    }
    // No row: the first request was refused a moment ago and freed the key.
    if (!data || data.status === null) {
      return fail(
        'idempotency_in_progress',
        'The first request with this Idempotency-Key has not finished. Try again shortly.',
        409,
        { 'Retry-After': '5' }
      );
    }
    return NextResponse.json(data.response, {
      status: data.status,
      headers: { 'Idempotency-Replayed': 'true' },
    });
  }
}

/** The caller asked not to send twice; without the table we can't promise it. */
function unavailable(): NextResponse {
  return fail(
    'idempotency_unavailable',
    'Idempotency-Key could not be checked, so nothing was done. Try again.',
    503,
    { 'Retry-After': '5' }
  );
}
