import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { startedBy, startedByMessage } from '@/lib/automations/usage'
import { notFound, readBasics, withForm } from '@/lib/forms/api'
import { normalizeScreens } from '@/lib/forms/definition'
import { FormError, deleteForm, loadForm } from '@/lib/forms/store'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const form = await loadForm(supabase, accountId, (await params).id)
    if (!form) return notFound()
    const { id, name, category, status, screens, meta_flow_id } = form
    return NextResponse.json({
      form: { id, name, category, status, screens, meta_flow_id },
      used_by: await startedBy(supabase, accountId, 'form_id', id),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT { name, category, screens } — only while it's a draft (agent+). */
export async function PUT(request: Request, { params }: Params) {
  return withForm(params, async (form, { db }) => {
    const body = await request.json().catch(() => null)
    const basics = readBasics(body)
    if (!form.screens) throw new FormError('This WhatsApp Flow was made elsewhere and is edited there.', 409)
    const screens = normalizeScreens(body?.screens)
    const { data, error } = await db
      .from('wa_forms')
      .update({ ...basics, screens, updated_at: new Date().toISOString() })
      .eq('id', form.id)
      // In the condition, not just checked before: it may be published meanwhile.
      .eq('status', 'draft')
      .select('screens')
    if (error) throw new Error(error.message)
    if (!data?.length) {
      throw new FormError("WhatsApp doesn't allow changes to a published Flow. Duplicate it instead.", 409)
    }
    return NextResponse.json({ screens })
  })
}

/** DELETE — with its answers (agent+). Refused while a chatbot uses it. */
export async function DELETE(_request: Request, { params }: Params) {
  return withForm(params, async (form, { db, accountId }) => {
    const used = await startedByMessage(db, accountId, 'form_id', form.id)
    if (used) throw new FormError(used, 409)
    await deleteForm(db, form)
  })
}
