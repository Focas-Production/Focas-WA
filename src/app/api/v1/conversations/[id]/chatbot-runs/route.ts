import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';

const MAX_RUNS = 100;

/**
 * GET /api/v1/conversations/{id}/chatbot-runs — the latest chatbot runs in a
 * conversation, newest first (scope: messages:read).
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'messages:read');
    const { id } = await params;

    const { data: conv } = await ctx.supabase
      .from('conversations')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!conv) return fail('not_found', 'Conversation not found', 404);

    const { data, error } = await ctx.supabase
      .from('flow_runs')
      .select('id, flow_id, status, started_at, ended_at, flows(name)')
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', id)
      .order('started_at', { ascending: false })
      .limit(MAX_RUNS);
    if (error) {
      console.error('[api/v1/chatbot-runs] list error:', error);
      return fail('internal', 'Failed to list chatbot runs', 500);
    }

    // supabase-js types a to-one embed as an array.
    const runs = (data ?? []) as unknown as {
      id: string;
      flow_id: string;
      status: string;
      started_at: string;
      ended_at: string | null;
      flows: { name: string } | null;
    }[];
    return ok(
      runs.map((r) => ({
        id: r.id,
        chatbot_id: r.flow_id,
        chatbot_name: r.flows?.name ?? null,
        status: r.status,
        started_at: r.started_at,
        ended_at: r.ended_at,
      }))
    );
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
