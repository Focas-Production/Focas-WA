import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { inUseMessage } from '@/lib/automations/usage'
import { parseMaterial } from '@/lib/reply-materials/validate'

type Params = { params: Promise<{ id: string }> }

export async function PUT(request: Request, { params }: Params) {
  const { id } = await params
  try {
    const { accountId } = await requireRole('agent')
    const parsed = parseMaterial(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { data, error } = await supabaseAdmin()
      .from('reply_materials')
      .update(parsed.value)
      .eq('id', id)
      .eq('account_id', accountId)
      .select()
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ material: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params
  try {
    const { accountId } = await requireRole('agent')
    const db = supabaseAdmin()
    const inUse = await inUseMessage(db, accountId, 'material_id', id)
    if (inUse) return NextResponse.json({ error: inUse }, { status: 409 })
    const { error } = await db
      .from('reply_materials')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
