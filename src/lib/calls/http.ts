import { NextResponse } from 'next/server'

import { toErrorResponse } from '@/lib/auth/account'
import { CallError } from '@/lib/calls/outbound'

export function toCallErrorResponse(err: unknown): NextResponse {
  return err instanceof CallError
    ? NextResponse.json({ error: err.message }, { status: err.status })
    : toErrorResponse(err)
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new CallError(400, `${field} is invalid`)
  }
  return value
}
