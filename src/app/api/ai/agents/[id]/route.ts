import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { AGENT_COLUMNS, loadAgent, parseAgent } from '@/lib/ai/agents'
import { startedBy, startedByMessage } from '@/lib/automations/usage'

type Params = { params: Promise<{ id: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => NextResponse.json({ error: 'Agent not found' }, { status: 404 })

/** GET — the agent, and the rules and chatbots that start it (any member). */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const [agent, started_by] = await Promise.all([
      loadAgent(supabase, accountId, id),
      startedBy(supabase, accountId, 'ai_agent_id', id),
    ])
    if (!agent) return notFound()
    return NextResponse.json({ agent, started_by })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PATCH — change any of its fields (admin+). */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const parsed = parseAgent(await request.json().catch(() => null), 'update')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { data, error } = await supabase
      .from('ai_agents')
      .update(parsed.value)
      .eq('id', id)
      .eq('account_id', accountId)
      .select(AGENT_COLUMNS)
      .maybeSingle()
    if (error) {
      console.error('[ai/agents PATCH]', error)
      return NextResponse.json({ error: 'Failed to save the agent' }, { status: 500 })
    }
    if (!data) return notFound()
    return NextResponse.json({ agent: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE — with its own documents (admin+). Refused while something starts it. */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const inUse = await startedByMessage(supabase, accountId, 'ai_agent_id', id)
    if (inUse) return NextResponse.json({ error: inUse }, { status: 409 })
    const { data, error } = await supabase
      .from('ai_agents')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
    if (error) {
      console.error('[ai/agents DELETE]', error)
      return NextResponse.json({ error: 'Failed to delete the agent' }, { status: 500 })
    }
    if (!data?.length) return notFound()
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
