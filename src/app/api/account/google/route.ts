import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accessToken, parseKeyFile } from '@/lib/google/sheets'
import { encrypt } from '@/lib/whatsapp/encryption'

/** The Google service account behind the chatbot's Google Sheets step. The
 *  private key never leaves the server again. */
export async function GET() {
  try {
    const { accountId } = await requireRole('agent')
    const { data, error } = await supabaseAdmin()
      .from('google_connections')
      .select('client_email')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ email: data?.client_email ?? null })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT { key } — the JSON key file's text (admin+). Tried before it's saved. */
export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await request.json().catch(() => null)
    const key = typeof body?.key === 'string' && body.key.length < 20_000 ? parseKeyFile(body.key) : null
    if (!key) {
      return NextResponse.json(
        { error: "This isn't a Google service account key file (JSON)." },
        { status: 400 },
      )
    }
    try {
      await accessToken(key)
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Google refused the key.' },
        { status: 400 },
      )
    }
    const { error } = await supabaseAdmin().from('google_connections').upsert({
      account_id: accountId,
      client_email: key.client_email,
      private_key: encrypt(key.private_key),
      updated_at: new Date().toISOString(),
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ email: key.client_email })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE() {
  try {
    const { accountId } = await requireRole('admin')
    const { error } = await supabaseAdmin()
      .from('google_connections')
      .delete()
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
