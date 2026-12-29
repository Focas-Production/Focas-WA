import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/** GET /api/flows/[id]/stats — customers reached, answered, failed per step. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const { supabase } = await getCurrentAccount()
    // Row level security limits this to the caller's own chatbots.
    const { data, error } = await supabase.rpc('flow_step_stats', { p_flow_id: id })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ steps: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
