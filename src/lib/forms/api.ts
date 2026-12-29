import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { FORM_CATEGORIES, FORM_NAME_MAX, type FormCategory } from './definition'
import { FormError, loadForm, type FormRow } from './store'

export const notFound = () =>
  NextResponse.json({ error: 'WhatsApp Flow not found' }, { status: 404 })

/** FormError and what Meta says are meant for the person; anything else isn't. */
export function formErrorResponse(err: unknown): NextResponse {
  if (err instanceof FormError) {
    return NextResponse.json({ error: err.message }, { status: err.status })
  }
  if (err instanceof MetaApiError) {
    return NextResponse.json({ error: `WhatsApp: ${err.message}` }, { status: 502 })
  }
  if (err instanceof Error && err.name === 'TimeoutError') {
    return NextResponse.json({ error: "WhatsApp didn't answer in time. Try again." }, { status: 504 })
  }
  return toErrorResponse(err)
}

/** Runs an action on one form of the caller's account (agent+). */
export async function withForm(
  params: Promise<{ id: string }>,
  action: (
    form: FormRow,
    ctx: { db: ReturnType<typeof supabaseAdmin>; accountId: string; userId: string },
  ) => Promise<NextResponse | void>,
): Promise<NextResponse> {
  try {
    const { accountId, userId } = await requireRole('agent')
    const db = supabaseAdmin()
    const form = await loadForm(db, accountId, (await params).id)
    if (!form) return notFound()
    return (await action(form, { db, accountId, userId })) ?? NextResponse.json({ ok: true })
  } catch (err) {
    return formErrorResponse(err)
  }
}

/** Name and category from a request body. */
export function readBasics(body: unknown): { name: string; category: FormCategory } {
  const b = (body ?? {}) as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name || name.length > FORM_NAME_MAX) {
    throw new FormError(`Give the WhatsApp Flow a name of up to ${FORM_NAME_MAX} characters.`)
  }
  const category = FORM_CATEGORIES.find((c) => c === b.category)
  if (!category) throw new FormError('Choose a category.')
  return { name, category }
}
