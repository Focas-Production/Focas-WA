import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { exportFile, toDraft } from '@/lib/flows/transfer'

/** GET /api/flows/[id]/export — download the chatbot as a file. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const { supabase, accountId } = await getCurrentAccount()
    const [flow, nodes] = await Promise.all([
      supabase.from('flows').select('*').eq('id', id).eq('account_id', accountId).maybeSingle(),
      supabase.from('flow_nodes').select('*').eq('flow_id', id).order('created_at'),
    ])
    const error = flow.error ?? nodes.error
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!flow.data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const slug = String(flow.data.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return new NextResponse(exportFile(toDraft(flow.data, nodes.data ?? [])), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${slug || 'chatbot'}.json"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
