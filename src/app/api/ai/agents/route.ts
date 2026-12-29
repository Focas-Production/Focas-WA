import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { AGENT_COLUMNS, MAX_AGENTS, parseAgent } from '@/lib/ai/agents'

/** GET /api/ai/agents — the account's AI support agents (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_agents')
      .select(`${AGENT_COLUMNS}, updated_at, ai_knowledge_documents(count)`)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
    if (error) {
      console.error('[ai/agents GET]', error)
      return NextResponse.json({ error: 'Failed to load agents' }, { status: 500 })
    }
    const agents = (data ?? []).map(({ ai_knowledge_documents, ...agent }) => ({
      ...agent,
      documents: (ai_knowledge_documents as unknown as { count: number }[])[0]?.count ?? 0,
    }))
    return NextResponse.json({ agents })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/ai/agents — create one (admin+). Starts switched off. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const parsed = parseAgent(await request.json().catch(() => null), 'create')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const { count } = await supabase
      .from('ai_agents')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if ((count ?? 0) >= MAX_AGENTS) {
      return NextResponse.json(
        { error: `The limit is ${MAX_AGENTS} agents. Delete one first.` },
        { status: 409 },
      )
    }
    const { data, error } = await supabase
      .from('ai_agents')
      .insert({ ...parsed.value, account_id: accountId, created_by: userId })
      .select(AGENT_COLUMNS)
      .single()
    if (error) {
      console.error('[ai/agents POST]', error)
      return NextResponse.json({ error: 'Failed to create the agent' }, { status: 500 })
    }
    return NextResponse.json({ agent: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
