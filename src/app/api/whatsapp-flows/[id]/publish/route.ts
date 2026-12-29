import { withForm } from '@/lib/forms/api'
import { publishForm } from '@/lib/forms/store'

export const maxDuration = 60

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withForm(params, (form, { db }) => publishForm(db, form))
}
