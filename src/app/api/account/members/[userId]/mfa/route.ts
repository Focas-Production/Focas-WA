// ============================================================
// DELETE /api/account/members/[userId]/mfa — reset a member's
// authenticator (lost phone). Admin+.
//
// Deleting a verified factor also signs the member out everywhere; if
// the team switch is on they set up again at the next login. The owner
// and the caller themselves can't be targeted, matching "Remove".
// ============================================================

import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const ctx = await requireRole("admin");

    const limit = checkRateLimit(
      `admin:memberMfaReset:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { userId } = await params;
    if (userId === ctx.userId) {
      return NextResponse.json(
        { error: "You cannot reset your own two-factor login" },
        { status: 400 },
      );
    }

    // The service-role client below bypasses RLS, so membership has to
    // be established here first.
    const { data: target, error: targetErr } = await ctx.supabase
      .from("profiles")
      .select("account_role")
      .eq("user_id", userId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();
    if (targetErr) {
      console.error("[member mfa reset] profile fetch error:", targetErr);
      return NextResponse.json(
        { error: "Failed to reset two-factor login" },
        { status: 500 },
      );
    }
    if (!target) {
      return NextResponse.json({ error: "Member not found" }, { status: 404 });
    }
    if (target.account_role === "owner") {
      return NextResponse.json(
        { error: "The owner's two-factor login cannot be reset here" },
        { status: 403 },
      );
    }

    const mfa = supabaseAdmin().auth.admin.mfa;
    const { data, error } = await mfa.listFactors({ userId });
    if (error) {
      console.error("[member mfa reset] listFactors error:", error);
      return NextResponse.json(
        { error: "Failed to reset two-factor login" },
        { status: 500 },
      );
    }

    for (const factor of data.factors) {
      const { error: deleteErr } = await mfa.deleteFactor({
        id: factor.id,
        userId,
      });
      if (deleteErr) {
        console.error("[member mfa reset] deleteFactor error:", deleteErr);
        return NextResponse.json(
          { error: "Failed to reset two-factor login" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({
      ok: true,
      hadFactor: data.factors.some((f) => f.status === "verified"),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
