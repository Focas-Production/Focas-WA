import { startedByMessage } from '@/lib/automations/usage'
import { withForm } from '@/lib/forms/api'
import { FormError, retireForm } from '@/lib/forms/store'

/** Stops new sends for good; the answers stay. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withForm(params, async (form, { db, accountId }) => {
    const used = await startedByMessage(db, accountId, 'form_id', form.id)
    if (used) throw new FormError(used, 409)
    await retireForm(db, form)
  })
}
