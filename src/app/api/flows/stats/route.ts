import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/** GET /api/flows/stats — triggered / finished / steps finished per chatbot. */
export async function GET() {
  try {
    const { supabase } = await getCurrentAccount()
    const { data, error } = await supabase.rpc('flow_stats')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ stats: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
