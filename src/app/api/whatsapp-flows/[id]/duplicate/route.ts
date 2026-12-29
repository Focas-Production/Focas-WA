import { NextResponse } from 'next/server'
import { withForm } from '@/lib/forms/api'
import { FORM_NAME_MAX } from '@/lib/forms/definition'
import { FormError } from '@/lib/forms/store'

/** A new draft with the same questions. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withForm(params, async (form, { db, accountId, userId }) => {
    if (!form.screens) throw new FormError('This WhatsApp Flow was made elsewhere and is edited there.', 409)
    const { data, error } = await db
      .from('wa_forms')
      .insert({
        account_id: accountId,
        user_id: userId,
        name: `${form.name.slice(0, FORM_NAME_MAX - 7)} (copy)`,
        category: form.category,
        screens: form.screens,
      })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    return NextResponse.json({ id: data.id }, { status: 201 })
  })
}
