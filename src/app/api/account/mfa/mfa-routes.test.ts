import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin",
  target: null as { account_role: string } | null,
  factors: [] as { id: string; status: string }[],
  filters: [] as [string, unknown][],
  rpc: vi.fn(),
  deleteFactor: vi.fn(),
  listFactors: vi.fn(),
}));

vi.mock("@/lib/auth/account", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireRole: async () => {
      if (h.role === "agent") throw new Error("forbidden");
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          h.filters.push([c, v]);
          return q;
        },
        maybeSingle: async () => ({ data: h.target, error: null }),
      };
      return {
        userId: "me",
        accountId: "acc",
        role: h.role,
        supabase: { rpc: h.rpc, from: () => q },
      };
    },
    toErrorResponse: () =>
      NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };
});

vi.mock("@/lib/flows/admin-client", () => ({
  supabaseAdmin: () => ({
    auth: {
      admin: {
        mfa: { listFactors: h.listFactors, deleteFactor: h.deleteFactor },
      },
    },
  }),
}));

const { PATCH } = await import("./route");
const { DELETE } = await import("../members/[userId]/mfa/route");

beforeEach(() => {
  vi.clearAllMocks();
  h.role = "admin";
  h.target = { account_role: "agent" };
  h.filters = [];
  h.factors = [{ id: "f1", status: "verified" }];
  h.rpc.mockImplementation(async (_n: string, a: { p_required: boolean }) => ({
    data: a.p_required,
    error: null,
  }));
  h.listFactors.mockImplementation(async () => ({
    data: { factors: h.factors },
    error: null,
  }));
  h.deleteFactor.mockResolvedValue({ data: {}, error: null });
});

const patch = (body: unknown) =>
  PATCH(
    new Request("https://app.test/api/account/mfa", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  );
const reset = (userId: string) =>
  DELETE(new Request("https://app.test/x", { method: "DELETE" }), {
    params: Promise.resolve({ userId }),
  });

describe("PATCH /api/account/mfa", () => {
  it("sets the switch", async () => {
    const res = await patch({ required: true });
    expect(res.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("set_mfa_required", {
      p_required: true,
    });
  });

  it("rejects a non-boolean and a non-admin", async () => {
    expect((await patch({ required: "yes" })).status).toBe(400);
    h.role = "agent";
    expect((await patch({ required: true })).status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("maps a missing code to 403", async () => {
    h.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "Confirm your authenticator code first" },
    });
    expect((await patch({ required: false })).status).toBe(403);
  });
});

describe("DELETE /api/account/members/[userId]/mfa", () => {
  it("deletes every factor of a member in the same account", async () => {
    h.factors.push({ id: "f2", status: "unverified" });
    expect((await reset("them")).status).toBe(200);
    expect(h.filters).toContainEqual(["account_id", "acc"]);
    expect(h.deleteFactor.mock.calls.map((c) => c[0])).toEqual([
      { id: "f1", userId: "them" },
      { id: "f2", userId: "them" },
    ]);
  });

  it("refuses self, the owner, other accounts and non-admins", async () => {
    expect((await reset("me")).status).toBe(400);
    h.target = { account_role: "owner" };
    expect((await reset("them")).status).toBe(403);
    h.target = null;
    expect((await reset("them")).status).toBe(404);
    h.role = "agent";
    expect((await reset("them")).status).toBe(403);
    expect(h.listFactors).not.toHaveBeenCalled();
    expect(h.deleteFactor).not.toHaveBeenCalled();
  });
});
