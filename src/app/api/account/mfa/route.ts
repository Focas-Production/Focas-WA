// ============================================================
// PATCH /api/account/mfa — turn two-factor login on or off for the
// whole team. Admin+.
//
// The set_mfa_required RPC (migration 074) does the real check: the
// caller must be admin+ and must have entered an authenticator code in
// this session.
// ============================================================

import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");

    const limit = checkRateLimit(
      `admin:mfa:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as
      | { required?: unknown }
      | null;
    if (typeof body?.required !== "boolean") {
      return NextResponse.json(
        { error: "'required' must be true or false" },
        { status: 400 },
      );
    }

    const { data, error } = await ctx.supabase.rpc("set_mfa_required", {
      p_required: body.required,
    });
    if (error) {
      if (error.code === "42501") {
        return NextResponse.json({ error: error.message }, { status: 403 });
      }
      console.error("[PATCH /api/account/mfa] RPC error:", error);
      return NextResponse.json(
        { error: "Failed to update two-factor login" },
        { status: 500 },
      );
    }

    return NextResponse.json({ required: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
