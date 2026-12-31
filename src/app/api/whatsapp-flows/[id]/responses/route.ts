import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { UUID } from '@/lib/forms/store'
import { notFound } from '@/lib/forms/api'
import { pageParams } from '@/lib/pagination'

const EXPORT_SIZE = 1000

/** GET ?q&from&to&page&limit[&export=1] — answers, newest first (any member). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase } = await getCurrentAccount()
    const { id } = await params
    if (!UUID.test(id)) return notFound()
    const query = new URL(request.url).searchParams
    const size = query.get('export') ? EXPORT_SIZE : pageParams(query).size
    const page = Math.min(100_000, Math.max(0, Math.floor(Number(query.get('page')) || 0)))
    const when = (key: string) => {
      const at = Date.parse(query.get(key) ?? '')
      return Number.isNaN(at) ? null : new Date(at).toISOString()
    }
    const { data, error } = await supabase.rpc('search_wa_form_responses', {
      p_form_id: id,
      p_query: query.get('q')?.slice(0, 200) || null,
      p_from: when('from'),
      p_to: when('to'),
      p_limit: size,
      p_offset: page * size,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const rows = (data ?? []) as { total: number }[]
    return NextResponse.json({
      responses: rows,
      total: rows[0]?.total ?? 0,
      page_size: size,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
