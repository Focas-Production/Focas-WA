import type { ApiKeyContext } from '@/lib/auth/api-context';

/** A template message requested through the API, for Broadcasts → API sends. */
export interface ApiSend {
  templateName: string | null;
  /** `to` as the caller gave it; kept only when the send was refused. */
  recipient: string | null;
  contactId?: string;
  /** Our `messages.id` once it went out; without it, `error` says why not. */
  messageId?: string;
  error?: string;
}

/** Never throws: the log must not turn a sent message into an API error. */
export async function recordApiSend(
  ctx: Pick<ApiKeyContext, 'supabase' | 'accountId' | 'keyId'>,
  send: ApiSend
): Promise<void> {
  try {
    const { error } = await ctx.supabase.from('api_sends').insert({
      account_id: ctx.accountId,
      api_key_id: ctx.keyId,
      template_name: send.templateName?.slice(0, 512) ?? null,
      ...(send.messageId
        ? { message_id: send.messageId }
        : {
            contact_id: send.contactId ?? null,
            recipient: send.recipient?.slice(0, 64) ?? null,
            error: (send.error || 'Unknown error').slice(0, 500),
          }),
    });
    if (error) throw error;
  } catch (err) {
    console.error('[api/v1] could not log a send:', err);
  }
}
