import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// --- Scenario knobs the mock reads -----------------------------------------
// `mockUser`         — what getUser() resolves to (a refreshed session ⇒ user,
//                      or null for the logged-out path).
// `refreshedCookies` — cookies Supabase writes via setAll() during getUser(),
//                      i.e. the freshly *rotated* auth token. The whole point
//                      of the test is that these must survive onto whatever
//                      response the middleware returns — including redirects.
let mockUser: { id: string; factors?: { status: string }[] } | null = null;
// Two-factor knobs: session level, team switch, and lookup failure.
let mockAal = "aal1";
let mockRequired: boolean | null = false;
const rpc = vi.fn(async () =>
  mockRequired === null
    ? { data: null, error: { message: "boom" } }
    : { data: mockRequired, error: null },
);
let refreshedCookies: Array<{
  name: string;
  value: string;
  options: Record<string, unknown>;
}> = [];

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: { setAll: (c: typeof refreshedCookies) => void };
    },
  ) => ({
    auth: {
      // Mirrors real auth-js: an expired access token is transparently
      // refreshed inside getUser(), which rotates the refresh token and
      // pushes the new cookies through setAll() before resolving.
      getUser: async () => {
        if (refreshedCookies.length) opts.cookies.setAll(refreshedCookies);
        return { data: { user: mockUser } };
      },
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: mockAal },
        }),
      },
    },
    rpc,
  }),
}));

// Imported after the mock is registered.
const { middleware } = await import("./middleware");

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  mockUser = null;
  refreshedCookies = [];
  mockAal = "aal1";
  mockRequired = false;
});

afterEach(() => vi.clearAllMocks());

const ROTATED = {
  name: "sb-test-auth-token",
  value: "rotated-refresh-token",
  options: { path: "/", httpOnly: true },
};

describe("middleware — refreshed auth cookies survive redirects", () => {
  it("carries the rotated token when redirecting a signed-in user off /login", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/login"),
    );

    // Redirect to /dashboard…
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
    // …and the rotated cookie MUST ride along, otherwise the browser keeps
    // replaying the now-consumed refresh token and the session wedges until
    // the user manually clears cookies.
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("carries the rotated token when redirecting an unauth user to /login", async () => {
    mockUser = null;
    // Even on the logged-out path getUser() may emit cookie writes (e.g.
    // clearing a dead session); those must not be dropped on the redirect.
    refreshedCookies = [{ ...ROTATED, value: "cleared" }];

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(res.cookies.get(ROTATED.name)?.value).toBe("cleared");
  });

  it("redirects a signed-in user with an invite token to /join/<token>", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/login?invite=abc123"),
    );

    expect(res.headers.get("location")).toContain("/join/abc123");
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("passes through (no redirect) for a signed-in user on a protected page", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    // No redirect — the normal NextResponse.next() already carries cookies.
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });
});

describe("middleware — two-factor gate", () => {
  const VERIFIED = [{ status: "verified" }];
  const go = (path: string) =>
    middleware(new NextRequest(`https://app.test${path}`));
  const location = (res: Response) =>
    res.headers.get("location")?.replace("https://app.test", "") ?? null;

  it("asks for a code when the switch is on and an app is set up", async () => {
    mockUser = { id: "u", factors: VERIFIED };
    mockRequired = true;
    refreshedCookies = [ROTATED];
    const res = await go("/inbox?c=1");
    expect(location(res)).toBe("/mfa?next=%2Finbox%3Fc%3D1");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("asks for setup when there is no verified app", async () => {
    mockUser = { id: "u", factors: [{ status: "unverified" }] };
    mockRequired = true;
    expect(location(await go("/dashboard"))).toBe(
      "/mfa/setup?next=%2Fdashboard",
    );
    // Being on the wrong step moves you to the right one, keeping next.
    expect(location(await go("/mfa?next=/inbox"))).toBe(
      "/mfa/setup?next=%2Finbox",
    );
    expect(location(await go("/mfa/setup"))).toBeNull();
  });

  it("lets an aal2 session through without a switch lookup", async () => {
    mockUser = { id: "u", factors: VERIFIED };
    mockRequired = true;
    mockAal = "aal2";
    expect(location(await go("/dashboard"))).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(location(await go("/mfa?next=/inbox"))).toBe("/inbox");
    expect(location(await go("/mfa?next=//evil.test"))).toBe("/dashboard");
  });

  it("keeps password-only login while the switch is off", async () => {
    mockUser = { id: "u", factors: VERIFIED };
    expect(location(await go("/dashboard"))).toBeNull();
    expect((await go("/api/contacts")).status).toBe(200);
  });

  it("returns 403 mfa_required for signed-in API calls", async () => {
    mockUser = { id: "u", factors: VERIFIED };
    mockRequired = true;
    const res = await go("/api/account/members");
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("mfa_required");
  });

  it("leaves calls without a login session alone", async () => {
    mockRequired = true;
    expect((await go("/api/v1/contacts")).status).toBe(200);
    expect((await go("/api/whatsapp/webhook")).status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
    expect(location(await go("/mfa"))).toBe("/login");
  });

  it("blocks when the switch cannot be read", async () => {
    mockUser = { id: "u" };
    mockRequired = null;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await go("/dashboard")).status).toBe(503);
    expect((await go("/api/account")).status).toBe(503);
    log.mockRestore();
  });

  it("keeps the invite destination and the email callback reachable", async () => {
    mockUser = { id: "u", factors: VERIFIED };
    mockRequired = true;
    expect(location(await go("/login?invite=abc"))).toBe(
      "/mfa?next=%2Fjoin%2Fabc",
    );
    expect(location(await go("/auth/callback?code=x"))).toBeNull();
  });
});
