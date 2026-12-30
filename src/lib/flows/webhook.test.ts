import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deliverable = vi.hoisted(() => vi.fn());
vi.mock("@/lib/webhooks/ssrf", () => ({ isDeliverableUrl: deliverable }));
import { pickValue, runWebhookStep } from "./webhook";
import type { WebhookNodeConfig } from "./types";

const values = { vars: { q: 'a "b"\nc', _internal: 3 }, contact: { name: "Asha" }, conversationId: "conv" };
const cfg = (o: Partial<WebhookNodeConfig> = {}): WebhookNodeConfig => ({ method: "POST", url: "https://a.b/x", next_node_key: "n", ...o });
const reply = (body: string, status = 200) => fetchMock.mockResolvedValue(new Response(body, { status }));
const fetchMock = vi.fn();

beforeEach(() => {
  deliverable.mockResolvedValue(true);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("pickValue", () => {
  const json = { data: { items: [{ name: "Pen" }], ok: false, zero: 0, none: null } };
  it.each([
    ["data.items.0.name", "Pen"],
    ["data.items[0].name", "Pen"],
    ["data.ok", "false"],
    ["data.zero", "0"],
    ["data.items", '[{"name":"Pen"}]'],
    ["data.none", undefined],
    ["data.missing.deep", undefined],
    ["data.constructor", undefined],
  ])("%s", (path, want) => expect(pickValue(json, path)).toBe(want));
});

describe("runWebhookStep", () => {
  it("keeps the JSON valid whatever the customer typed", async () => {
    reply("{}");
    await runWebhookStep(cfg({ body: '{"q":"{{vars.q}}"}' }), values);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ q: 'a "b"\nc' });
  });
  it("sends contact and answers by default, without internal values", async () => {
    reply("{}");
    await runWebhookStep(cfg(), values);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ conversation_id: "conv", contact: { name: "Asha" }, vars: { q: values.vars.q } });
  });
  it("sends the chosen fields, custom ones included", async () => {
    reply("{}");
    const fields = [
      { name: "phone", value: "{{contact.phone}}" },
      { name: "city", value: "{{custom.Home City}}" },
      { name: "source", value: "bot {{custom.gone}}" },
      { name: "", value: "x" },
    ];
    const known = { ...values, contact: { phone: "+91" }, custom: { "Home city": 'a "b"' } };
    await runWebhookStep(cfg({ body_mode: "fields", fields, body: "{ignored" }), known);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ phone: "+91", city: 'a "b"', source: "bot " });
    reply("{}");
    await runWebhookStep(cfg({ method: "GET", url: "https://a.b/x?k=1", fields: fields.slice(0, 2) }), known);
    expect(fetchMock.mock.calls[1][0]).toBe("https://a.b/x?k=1&phone=%2B91&city=a+%22b%22");
  });
  it("sends everything when asked to, custom fields included", async () => {
    reply("{}");
    await runWebhookStep(cfg({ body_mode: "all", body: '{"old":1}' }), { ...values, custom: { City: "Pune" } });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ contact: { name: "Asha" }, custom_fields: { City: "Pune" } });
  });
  it("sets headers but not the reserved ones", async () => {
    reply("{}");
    await runWebhookStep(cfg({ headers: [{ name: "X-Key", value: "{{vars.q}}" }, { name: "Host", value: "evil" }, { name: "", value: "x" }] }), values);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ "X-Key": 'a "b" c', "Content-Type": "application/json" });
  });
  it("sends no body with GET", async () => {
    reply("{}");
    await runWebhookStep(cfg({ method: "GET" }), values);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET", body: undefined, redirect: "manual" });
  });
  it("saves values and clears missing ones", async () => {
    reply('{"data":{"s":"shipped"}}');
    const r = await runWebhookStep(cfg({ save: [{ path: "data.s", var_key: "s" }, { path: "data.x", var_key: "x" }, { path: "data.s", var_key: "_hack" }] }), values);
    expect(r.vars).toEqual({ s: "shipped", x: "" });
  });
  it("checks the final address, after answers are filled in", async () => {
    deliverable.mockResolvedValue(false);
    await expect(runWebhookStep(cfg({ url: "{{vars.link}}" }), { ...values, vars: { link: "http://169.254.169.254/" } })).rejects.toThrow("not allowed");
    expect(deliverable).toHaveBeenCalledWith("http://169.254.169.254/");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([[404], [302], [500]])("treats %i as a failure", async (status) => {
    reply("no", status);
    await expect(runWebhookStep(cfg(), values)).rejects.toThrow(String(status));
  });
  it("reports a response that isn't JSON or is too large", async () => {
    const save = [{ path: "a", var_key: "a" }];
    reply("<html>");
    await expect(runWebhookStep(cfg({ save }), values)).rejects.toThrow("not JSON");
    reply("x".repeat(300 * 1024));
    await expect(runWebhookStep(cfg({ save }), values)).rejects.toThrow("256 KB");
  });
});
