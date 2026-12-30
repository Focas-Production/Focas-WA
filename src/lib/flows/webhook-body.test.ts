import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The test server is on this machine, which real webhooks may not call.
vi.mock("@/lib/webhooks/ssrf", () => ({ isDeliverableUrl: async () => true }));
import { interpolateVars } from "./interpolate";
import type { WebhookNodeConfig } from "./types";
import { runWebhookStep } from "./webhook";
import { fillWebhookFields, webhookBodyMode, webhookFields, webhookFieldsToJson } from "./webhook-body";

const custom = { City: "Pune", city: "lower", 'Height 5" x': "tall", "பெயர்": "ஆஷா 🙂", "A.B (c) $&": "odd", Empty: "" };
const values = {
  vars: { q: 'a "b"\n\\c & d=1', n: 0 },
  contact: { name: "Asha", phone: "+911234567890", email: null },
  custom,
  conversationId: "conv",
};

describe("custom field placeholders", () => {
  it.each([
    ["{{custom.City}}", "Pune"],
    ["{{custom.city}}", "lower"],
    ["{{ custom.CITY }}", "Pune"],
    ['{{custom.Height 5" x}}', "tall"],
    ["{{custom.பெயர்}}", "ஆஷா 🙂"],
    ["{{custom.A.B (c) $&}}", "odd"],
    ["{{custom.Empty}}|{{custom.none}}|{{custom.constructor}}", "||"],
    ["{{contact.email}}|{{contact.id}}|{{vars.n}}", "||0"],
    ["{{custom.}} {{other.x}}", "{{custom.}} {{other.x}}"],
  ])("%s", (text, want) => expect(interpolateVars(text, values)).toBe(want));
  it("doesn't fill in placeholders a customer typed", () => {
    expect(interpolateVars("{{vars.q}}", { ...values, vars: { q: "{{contact.phone}}" } })).toBe("{{contact.phone}}");
  });
});

describe("chosen fields", () => {
  it.each([
    [{}, "all"], [{ body: "  " }, "all"], [{ body: "{}" }, "json"],
    [{ body: "{}", body_mode: "fields" }, "fields"], [{ body: "", body_mode: "json" }, "json"],
    [{ body: "{}", body_mode: "junk" }, "json"],
  ])("mode of %j is %s", (cfg, want) => expect(webhookBodyMode(cfg as never)).toBe(want));
  it("survives malformed rows", () => {
    expect(webhookFields("x")).toEqual([]);
    expect(fillWebhookFields([null, 3, { value: "x" }, { name: 1, value: 2 }] as never, values)).toEqual({ 1: "2" });
  });
  it("keeps odd field names usable when switching to JSON", () => {
    const json = webhookFieldsToJson([{ name: 'h"', value: '{{custom.Height 5" x}}' }, { name: "t", value: 'say "hi"' }]);
    expect(JSON.parse(interpolateVars(json, values))).toEqual({ 'h"': "tall", t: 'say "hi"' });
  });
});

describe("over real HTTP", () => {
  let server: Server;
  let base = "";
  let got: { method?: string; url?: string; type?: string; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ method: req.method, url: req.url, type: req.headers["content-type"], body });
        if (req.url === "/moved") return res.writeHead(302, { location: "/x" }).end();
        if (req.url === "/bad") return res.writeHead(500).end();
        res.end('{"ok":{"id":7}}');
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());
  beforeEach(() => void (got = []));
  const call = (o: Partial<WebhookNodeConfig>, path = "/x") =>
    runWebhookStep({ method: "POST", url: base + path, next_node_key: "n", ...o }, values);
  const fields = [
    { name: "phone", value: "{{contact.phone}}" },
    { name: "name", value: "{{custom.பெயர்}}" },
    { name: "answer", value: "{{vars.q}}" },
  ];
  const want = { phone: "+911234567890", name: "ஆஷா 🙂", answer: values.vars.q };

  it("POST delivers the exact values and keeps the reply", async () => {
    const r = await call({ body_mode: "fields", fields, save: [{ path: "ok.id", var_key: "id" }] });
    expect(got[0]).toMatchObject({ method: "POST", type: "application/json" });
    expect(JSON.parse(got[0].body)).toEqual(want);
    expect(r.vars).toEqual({ id: "7" });
  });
  it("GET escapes values and keeps the address's own parameters", async () => {
    await call({ method: "GET", fields }, "/x?k=1#top");
    const url = new URL(got[0].url!, base);
    expect(Object.fromEntries(url.searchParams)).toEqual({ k: "1", ...want });
    expect(got[0].body).toBe("");
  });
  it("an older GET step's address is untouched", async () => {
    await call({ method: "GET" }, "/x?a=%20b");
    expect(got[0].url).toBe("/x?a=%20b");
  });
  it("older POST steps still send everything", async () => {
    await call({ body: "" });
    expect(JSON.parse(got[0].body)).toEqual({ conversation_id: "conv", contact: values.contact, custom_fields: custom, vars: values.vars });
  });
  it.each(["/moved", "/bad"])("%s counts as failed", async (path) => {
    await expect(call({ fields, body_mode: "fields" }, path)).rejects.toThrow("the server answered");
    expect(got).toHaveLength(1);
  });
});
