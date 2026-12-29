import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { createDraft } from '@/lib/flows/create'
import {
  MAX_IMPORT_BYTES,
  dropUnknownIds,
  parseImport,
  referencedIds,
} from '@/lib/flows/transfer'

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** POST /api/flows/import — create a draft from an exported file. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const raw = await request.text()
    if (raw.length > MAX_IMPORT_BYTES) {
      return NextResponse.json({ error: 'The file is larger than 1 MB.' }, { status: 413 })
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return NextResponse.json({ error: "This isn't a valid chatbot file." }, { status: 400 })
    }
    const parsed = parseImport(json)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    // The file may come from another account: keep only references that
    // exist in this one. Read through the caller's own access.
    const ids = referencedIds(parsed.draft).filter((id) => UUID.test(id))
    const known = new Set<string>()
    if (ids.length > 0) {
      const lookups = await Promise.all([
        ...(['tags', 'teams', 'flows', 'custom_fields', 'ai_agents', 'wa_forms'] as const).map((table) =>
          supabase.from(table).select('id').eq('account_id', accountId).in('id', ids),
        ),
        supabase.from('profiles').select('id:user_id').eq('account_id', accountId).in('user_id', ids),
      ])
      for (const { data, error } of lookups) {
        if (error) return NextResponse.json({ error: error.message }, { status: 500 })
        for (const row of data ?? []) known.add((row as { id: string }).id)
      }
    }
    const flow = await createDraft(
      supabaseAdmin(),
      { accountId, userId },
      dropUnknownIds(parsed.draft, known),
    )
    return NextResponse.json({ flow }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
