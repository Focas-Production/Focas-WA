/**
 * Google Sheets through a service account: the owner shares a sheet with the
 * account's e-mail address, so no consent screen or stored login is needed.
 */

import { createSign } from 'node:crypto'
import { spreadsheetId } from './spreadsheet-id'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://sheets.googleapis.com/v4/spreadsheets'
const TIMEOUT_MS = 10_000
/** Rows read when looking for one. */
const MAX_ROWS = 20_000

export interface GoogleKey {
  client_email: string
  private_key: string
}

/** The JSON key file Google hands out; null when it's something else. */
export function parseKeyFile(text: string): GoogleKey | null {
  try {
    const { type, client_email, private_key } = JSON.parse(text) as Record<string, unknown>
    if (
      type !== 'service_account' ||
      typeof client_email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(client_email) ||
      typeof private_key !== 'string' ||
      !private_key.includes('PRIVATE KEY')
    ) {
      return null
    }
    // Only these two: the file also names a token address, which we ignore.
    return { client_email, private_key }
  } catch {
    return null
  }
}

/** 0 → A, 26 → AA */
export function columnLetter(index: number): string {
  let out = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out
  }
  return out
}

const tokens = new Map<string, { token: string; until: number }>()

export async function accessToken(key: GoogleKey): Promise<string> {
  // The key is part of the cache key: a replaced key must be tried itself.
  const cacheKey = `${key.client_email}\n${key.private_key}`
  const cached = tokens.get(cacheKey)
  if (cached && cached.until > Date.now()) return cached.token
  const now = Math.floor(Date.now() / 1000)
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`
  let signature: string
  try {
    signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')
  } catch {
    throw new Error('The private key in the Google key file is damaged.')
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error_description?: string
  }
  if (!res.ok || !json.access_token) {
    throw new Error(`Google refused the key: ${json.error_description ?? res.status}`)
  }
  tokens.set(cacheKey, {
    token: json.access_token,
    until: Date.now() + ((json.expires_in ?? 3600) - 300) * 1000,
  })
  return json.access_token
}

export interface SheetStep {
  operation: 'append' | 'find' | 'update'
  /** Web address or id. */
  spreadsheet: string
  /** Tab name; empty → the first one. */
  sheet?: string
  /** Values to write, by column heading. */
  values?: { column: string; value: string }[]
  /** Which row to find or update. */
  match_column?: string
  match_value?: string
  /** Values to keep from the row that was found. */
  save?: { column: string; var_key: string }[]
}

const same = (a: unknown, b: string) =>
  String(a ?? '').trim().toLowerCase() === b.trim().toLowerCase()

/** Runs one step. Throws when it can't, or when no row matches. */
export async function runSheetStep(
  key: GoogleKey,
  step: SheetStep,
): Promise<Record<string, string>> {
  const id = spreadsheetId(step.spreadsheet)
  if (!id) throw new Error('the Google Sheet address is not valid')
  const token = await accessToken(key)
  const api = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${API}/${id}/${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const json = (await res.json().catch(() => ({}))) as {
      values?: unknown[][]
      error?: { message?: string }
    }
    if (res.status === 403 || res.status === 404) {
      throw new Error(`share the sheet with ${key.client_email} as an editor`)
    }
    if (!res.ok) throw new Error(`Google Sheets: ${json.error?.message ?? res.status}`)
    return json
  }
  const tab = step.sheet?.trim() ? `'${step.sheet.trim().replace(/'/g, "''")}'!` : ''
  const range = (a1: string) => encodeURIComponent(`${tab}${a1}`)

  const head = (await api(`values/${range('1:1')}`)).values?.[0] ?? []
  const columnOf = (name: string) => {
    const at = head.findIndex((h) => same(h, name))
    if (at < 0 || !name.trim()) throw new Error(`the sheet has no column called "${name}" in its first row`)
    return at
  }
  const values = (step.values ?? []).map((v) => ({ at: columnOf(v.column), value: v.value }))
  // RAW: what a customer types is stored as text, never run as a formula.
  if (step.operation === 'append') {
    const row: string[] = Array(Math.max(0, ...values.map((v) => v.at + 1))).fill('')
    for (const v of values) row[v.at] = v.value
    await api(`values/${range('A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: 'POST',
      body: JSON.stringify({ values: [row] }),
    })
    return {}
  }

  const wanted = step.match_value ?? ''
  if (!wanted.trim()) throw new Error('there is nothing to look for: the value is empty')
  const letter = columnLetter(columnOf(step.match_column ?? ''))
  const saves = (step.save ?? []).map((s) => ({ at: columnOf(s.column), var_key: s.var_key }))
  const column = (await api(`values/${range(`${letter}2:${letter}${MAX_ROWS}`)}?majorDimension=COLUMNS`)).values?.[0] ?? []
  const found = column.findIndex((cell) => same(cell, wanted))
  if (found < 0) throw new Error(`no row has "${step.match_column}" = "${wanted}"`)
  const rowNumber = found + 2

  if (step.operation === 'update') {
    await api('values:batchUpdate', {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: values.map((v) => ({
          range: `${tab}${columnLetter(v.at)}${rowNumber}`,
          values: [[v.value]],
        })),
      }),
    })
    return {}
  }
  const row = (await api(`values/${range(`${rowNumber}:${rowNumber}`)}`)).values?.[0] ?? []
  return Object.fromEntries(saves.map((s) => [s.var_key, String(row[s.at] ?? '').slice(0, 2000)]))
}
