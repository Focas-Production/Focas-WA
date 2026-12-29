import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { createDraft } from '@/lib/flows/create'
import { toDraft } from '@/lib/flows/transfer'

/** POST /api/flows/[id]/duplicate — copy a chatbot as a new draft. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const { supabase, accountId, userId } = await requireRole('agent')
    const [flow, nodes] = await Promise.all([
      supabase.from('flows').select('*').eq('id', id).eq('account_id', accountId).maybeSingle(),
      supabase.from('flow_nodes').select('*').eq('flow_id', id).order('created_at'),
    ])
    const error = flow.error ?? nodes.error
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!flow.data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const draft = toDraft(flow.data, nodes.data ?? [])
    const copy = await createDraft(supabaseAdmin(), { accountId, userId }, {
      ...draft,
      name: `${draft.name} (copy)`,
    })
    return NextResponse.json({ flow: copy }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
