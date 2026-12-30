import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Chatbots end to end against an in-memory database: every new step, replies
// off the path, delays, chained chatbots and sends that WhatsApp refuses.
const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import("@/lib/test/memory-db").memoryDb>,
  sent: [] as { kind: string; text?: string; [k: string]: unknown }[],
  refuse: null as string | null,
  action: vi.fn(),
  webhook: vi.fn(),
  sheet: vi.fn(),
}));
vi.mock("./admin-client", () => ({ supabaseAdmin: () => h.db.client }));
vi.mock("./meta-send", () => {
  const send = (kind: string) => async (a: Record<string, unknown>) => {
    if (h.refuse === kind) throw new Error("Meta said no");
    h.sent.push({ kind, ...a, text: (a.text ?? a.bodyText) as string });
    return { whatsapp_message_id: `wamid-${h.sent.length}` };
  };
  return {
    engineSendText: send("text"),
    engineSendMedia: send("media"),
    engineSendCtaUrl: send("cta"),
    engineSendInteractiveButtons: send("buttons"),
    engineSendInteractiveList: send("list"),
    engineSendForm: async (a: Record<string, unknown>) => {
      const r = await send("form")(a);
      (h.db.tables.wa_form_sends ??= []).push({ id: `send-${h.sent.length}`, account_id: a.accountId, form_id: a.formId, flow_run_id: a.flowRunId });
      return r;
    },
    engineSendCatalog: send("catalog"),
  };
});
vi.mock("@/lib/automations/engine", () => ({ runSingleAction: h.action }));
vi.mock("@/lib/google/connection", () => ({ loadGoogleKey: async () => ({}) }));
vi.mock("@/lib/google/sheets", () => ({ runSheetStep: h.sheet }));
vi.mock("./webhook", () => ({ runWebhookStep: h.webhook }));
vi.mock("@/lib/whatsapp/typing-ack", () => ({ ackInboundWithTyping: vi.fn() }));
vi.mock("@/lib/contacts/tag-events", () => ({ addContactTagAndDispatch: vi.fn() }));

import { memoryDb } from "@/lib/test/memory-db";
import { dispatchInboundToFlows, startFlowForContact, wakeDueRuns } from "./engine";

const A = "acct";
type Step = [key: string, type: string, config?: Record<string, unknown>];

function bot(id: string, steps: Step[], extra: Record<string, unknown> = {}) {
  (h.db.tables.flows ??= []).push({
    id, account_id: A, user_id: "u", name: id, status: "active", trigger_type: "keyword",
    trigger_config: { keywords: [id] }, entry_node_id: steps[0][0], fallback_policy: null, ...extra,
  });
  (h.db.tables.flow_nodes ??= []).push(
    ...steps.map(([node_key, node_type, config = {}]) => ({ id: `${id}-${node_key}`, flow_id: id, node_key, node_type, config })),
  );
}
let n = 0;
const say = (text: string, reply_id?: string) =>
  dispatchInboundToFlows({
    accountId: A, userId: "u", contactId: "c1", conversationId: "conv", isFirstInboundMessage: false,
    message: reply_id
      ? { kind: "interactive_reply", reply_id, reply_title: text, meta_message_id: `m${++n}` }
      : { kind: "text", text, meta_message_id: `m${++n}` },
  });
const runs = () => h.db.tables.flow_runs ?? [];
const run = () => runs()[runs().length - 1];
const texts = () => h.sent.map((s) => s.text);
const errors = () => (h.db.tables.flow_run_events ?? []).filter((e) => e.event_type === "error").map((e) => (e.payload as { reason: string }).reason);
const msg = (key: string, text: string, next = "end"): Step => [key, "send_message", { text, next_node_key: next }];
const END: Step = ["end", "end"];
const YESNO = (extra = {}): Step => ["ask", "send_buttons", {
  text: "Ready {{contact.name}}?",
  buttons: [{ reply_id: "y", title: "Yes", next_node_key: "yes" }, { reply_id: "n", title: "No", next_node_key: "no" }],
  ...extra,
}];

beforeEach(() => {
  h.db = memoryDb();
  h.db.tables.contacts = [{ id: "c1", account_id: A, name: "Asha", phone: "+91", allow_campaign: true }];
  h.db.tables.conversations = [{ id: "conv", account_id: A, contact_id: "c1", status: "open" }];
  h.sent = [];
  h.refuse = null;
  h.action.mockReset().mockResolvedValue("ok");
  h.sheet.mockReset().mockResolvedValue({});
  h.webhook.mockReset().mockResolvedValue({ status: 200, vars: {} });
});
afterEach(() => vi.useRealTimers());

describe("a send WhatsApp refuses", () => {
  const list: Step = ["ask", "send_list", { text: "Pick", button_label: "Open", sections: [{ rows: [{ reply_id: "y", title: "Yes", next_node_key: "end" }] }] }];
  it.each([
    ["buttons", YESNO()],
    ["list", list],
    ["cta", ["ask", "send_cta_url", { text: "x", button_text: "Go", url: "https://a.b", next_node_key: "end" }] as Step],
  ])("ends the run instead of leaving the customer stuck (%s)", async (kind, step) => {
    bot("hi", [step, END]);
    h.refuse = kind;
    await say("hi");
    expect(run().status).toBe("failed");
    // Not stuck: the same keyword works again straight away.
    h.refuse = null;
    expect((await say("hi")).consumed).toBe(true);
    expect(runs()).toHaveLength(2);
    expect(h.sent).toHaveLength(1);
  });
  it("keeps waiting when only asking again fails", async () => {
    bot("hi", [YESNO(), END]);
    await say("hi");
    h.refuse = "buttons";
    expect((await say("???")).outcome).toBe("fallback_fired");
    expect(run().status).toBe("active");
  });
});

describe("replies to buttons", () => {
  beforeEach(() => bot("hi", [YESNO({ default_next: "other" }), msg("yes", "great"), msg("no", "fine"), msg("other", "ok?"), END]));
  it("fills in the contact's name", async () => {
    await say("hi");
    expect(texts()).toEqual(["Ready Asha?"]);
  });
  it.each([
    ["tapped", "Yes", "y", "great"],
    ["typed, any case", "  yES ", undefined, "great"],
    ["something else", "maybe", undefined, "ok?"],
    ["an old button", "Old", "gone", "ok?"],
  ])("%s", async (_, text, id, answer) => {
    await say("hi");
    await say(text, id);
    expect(texts()).toEqual(["Ready Asha?", answer]);
    expect(run().status).toBe("completed");
  });
});

describe("fallback", () => {
  it("says the fallback message, asks again, then hands over", async () => {
    bot("hi", [YESNO(), msg("yes", "a"), msg("no", "b"), END], {
      fallback_policy: { on_unknown_reply: "reprompt", max_reprompts: 1, on_exhaust: "handoff", on_timeout_hours: 1, fallback_message: "Sorry {{contact.name}}" },
    });
    await say("hi");
    await say("what");
    expect(texts()).toEqual(["Ready Asha?", "Sorry Asha", "Ready Asha?"]);
    await say("what");
    expect(run().status).toBe("handed_off");
    expect(h.db.tables.conversations[0].status).toBe("pending");
  });
  it.each([
    ["email", "nope", "a@b.co", "a@b.co"],
    ["phone", "12", "+91 98765-43210", "+91 98765-43210"],
    ["number", "ten", "1,200.50", "1,200.50"],
  ])("only accepts a valid %s", async (validation, bad, good, saved) => {
    bot("hi", [["q", "collect_input", { prompt_text: "?", var_key: "v", validation, invalid_text: "Not valid", next_node_key: "m" }], msg("m", "Got {{vars.v}}"), END]);
    await say("hi");
    await say(bad);
    expect(texts()).toEqual(["?", "Not valid", "?"]);
    await say(good);
    expect(texts().at(-1)).toBe(`Got ${saved}`);
  });
});

describe("steps that act on the CRM", () => {
  it("sends a template with answers filled in", async () => {
    bot("hi", [["t", "send_template", { template_name: "promo", language: "en", variables: { 1: "{{contact.name}}" }, next_node_key: "end" }], END]);
    await say("hi");
    expect(h.action).toHaveBeenCalledWith(expect.objectContaining({ stepType: "send_template", accountId: A, conversationId: "conv", config: expect.objectContaining({ variables: { 1: "Asha" } }) }));
  });
  it("stops when the template can't be sent", async () => {
    bot("hi", [["t", "send_template", { template_name: "promo", next_node_key: "m" }], msg("m", "never"), END]);
    h.action.mockRejectedValue(new Error("paused"));
    await say("hi");
    expect(run()).toMatchObject({ status: "failed", end_reason: "send_template_failed" });
    expect(h.sent).toEqual([]);
  });
  it("updates the contact and uses the new detail afterwards", async () => {
    bot("hi", [["q", "collect_input", { prompt_text: "Name?", var_key: "name", next_node_key: "u" }], ["u", "update_contact", { field: "name", value: "{{vars.name}}", next_node_key: "m" }], msg("m", "Hi {{contact.name}}"), END]);
    h.action.mockImplementation(async ({ config }) => void (h.db.tables.contacts[0].name = config.value));
    await say("hi");
    await say("Ravi");
    expect(texts().at(-1)).toBe("Hi Ravi");
  });
  it("carries on when assigning fails", async () => {
    bot("hi", [["a", "assign", { mode: "team", team_id: "t", next_node_key: "m" }], msg("m", "still here"), END]);
    h.action.mockRejectedValue(new Error("empty team"));
    await say("hi");
    expect(texts()).toEqual(["still here"]);
    expect(errors()).toEqual(["assign_failed"]);
  });
  it("changes the chat status and campaign opt-in", async () => {
    bot("hi", [["s", "chat_status", { status: "closed", next_node_key: "u" }], ["u", "subscription", { mode: "unsubscribe", next_node_key: "end" }], END]);
    await say("hi");
    expect(h.db.tables.conversations[0].status).toBe("closed");
    expect(h.db.tables.contacts[0].allow_campaign).toBe(false);
  });
  it("escapes answers in link addresses", async () => {
    bot("hi", [["q", "collect_input", { prompt_text: "?", var_key: "q", next_node_key: "l" }], ["l", "send_cta_url", { text: "Open", button_text: "Go", url: "https://a.b/?q={{vars.q}}", next_node_key: "end" }], END]);
    await say("hi");
    await say("x&admin=1");
    expect(h.sent.at(-1)?.url).toBe("https://a.b/?q=x%26admin%3D1");
  });
});

describe("webhook step", () => {
  const steps = (error_next?: string): Step[] => [["w", "webhook", { method: "GET", url: "https://a.b", next_node_key: "ok", error_next }], msg("ok", "status {{vars.s}}"), msg("bad", "failed"), END];
  it("keeps values for later steps", async () => {
    bot("hi", steps("bad"));
    h.webhook.mockResolvedValue({ status: 200, vars: { s: "shipped" } });
    await say("hi");
    expect(texts()).toEqual(["status shipped"]);
    expect(run().vars).toMatchObject({ s: "shipped" });
    expect(h.webhook.mock.calls[0][1].contact).toMatchObject({ name: "Asha" });
  });
  it("sends the custom field's current value, also after a delay", async () => {
    const row = { contact_id: "c1", value: "Pune", custom_fields: { field_name: "City" } };
    h.db.tables.contact_custom_values = [row];
    h.action.mockImplementation(async ({ config }) => void (row.value = config.value));
    bot("hi", [
      ["u", "update_contact", { field: "custom:1", value: "Delhi", next_node_key: "w" }],
      ["w", "webhook", { method: "POST", url: "https://a.b", next_node_key: "d" }],
      ["d", "delay", { amount: 5, unit: "minutes", next_node_key: "w2" }],
      ["w2", "webhook", { method: "POST", url: "https://a.b", next_node_key: "end" }], END,
    ]);
    await say("hi");
    row.value = "Goa";
    run().wake_at = new Date(Date.now() - 1000).toISOString();
    await wakeDueRuns();
    expect(h.webhook.mock.calls.map((c) => c[1].custom.City)).toEqual(["Delhi", "Goa"]);
  });
  it("knows the contact's custom fields", async () => {
    h.db.tables.contact_custom_values = [
      { contact_id: "c1", value: "Pune", custom_fields: { field_name: "City" } },
      { contact_id: "other", value: "Delhi", custom_fields: { field_name: "City" } },
    ];
    bot("hi", [["w", "webhook", { method: "POST", url: "https://a.b", next_node_key: "ok" }], msg("ok", "from {{custom.City}}"), END]);
    await say("hi");
    expect(h.webhook.mock.calls[0][1].custom).toEqual({ City: "Pune" });
    expect(texts()).toEqual(["from Pune"]);
  });
  it.each([["bad", "failed"], [undefined, "status "]])("failure goes to %s", async (to, text) => {
    bot("hi", steps(to));
    h.webhook.mockRejectedValue(new Error("500"));
    await say("hi");
    expect(texts()).toEqual([text]);
    expect(errors()).toEqual(["webhook_failed"]);
  });
});

describe("time delay", () => {
  const start = async () => {
    vi.useFakeTimers({ now: new Date("2026-12-29T10:00:00Z") });
    bot("hi", [msg("a", "one", "d"), ["d", "delay", { amount: 10, unit: "minutes", next_node_key: "ask" }], YESNO(), msg("yes", "great"), msg("no", "fine"), END]);
    await say("hi");
  };
  it("waits, continues once, then answers work", async () => {
    await start();
    expect(await wakeDueRuns()).toBe(0);
    expect(texts()).toEqual(["one"]);
    vi.setSystemTime(new Date("2026-12-29T10:10:01Z"));
    expect(await Promise.all([wakeDueRuns(), wakeDueRuns()]).then((x) => x[0] + x[1])).toBe(1);
    expect(texts()).toEqual(["one", "Ready Asha?"]);
    await say("Yes", "y");
    expect(run().status).toBe("completed");
  });
  it("leaves messages sent meanwhile to rules and AI", async () => {
    await start();
    expect(await say("hello?")).toMatchObject({ consumed: false });
    expect(run().status).toBe("active");
    expect(texts()).toEqual(["one"]);
  });
  it("does not step in while the delay is just being continued", async () => {
    await start();
    Object.assign(run(), { wake_at: null, last_advanced_at: new Date().toISOString() });
    expect((await say("hello?")).consumed).toBe(false);
    expect(texts()).toEqual(["one"]);
  });
  it("recovers on the next message when continuing was cut short", async () => {
    await start();
    Object.assign(run(), { wake_at: null });
    vi.setSystemTime(new Date("2026-12-29T10:20:00Z"));
    await say("hello?");
    expect(texts()).toEqual(["one", "Ready Asha?"]);
  });
  it("fails cleanly when the step was deleted meanwhile", async () => {
    await start();
    h.db.tables.flow_nodes = [];
    vi.setSystemTime(new Date("2026-12-29T10:11:00Z"));
    await wakeDueRuns();
    expect(run().status).toBe("failed");
  });
});

describe("another chatbot and the AI agent", () => {
  it("continues in the other chatbot with the answers", async () => {
    bot("hi", [["q", "collect_input", { prompt_text: "?", var_key: "city", next_node_key: "go" }], ["go", "start_flow", { flow_id: "two" }]]);
    bot("two", [YESNO({ text: "{{vars.city}}?" }), msg("yes", "a"), msg("no", "b"), END]);
    await say("hi");
    await say("Pune");
    expect(texts()).toEqual(["?", "Pune?"]);
    expect(runs().map((r) => r.status)).toEqual(["completed", "active"]);
    await say("Yes", "y");
    expect(run().vars).toEqual({ city: "Pune" });
  });
  it("stops chatbots that keep starting each other", async () => {
    bot("hi", [["go", "start_flow", { flow_id: "two" }]]);
    bot("two", [["go", "start_flow", { flow_id: "hi" }]]);
    await say("hi");
    expect(runs().filter((r) => r.status === "active")).toEqual([]);
    expect(runs().length).toBeLessThan(10);
    expect(errors()).toContain("too_many_chained_chatbots");
  });
  it.each([["draft", {}], ["foreign", { account_id: "other" }]])("reports a %s chatbot", async (_, extra) => {
    bot("hi", [["go", "start_flow", { flow_id: "two" }]]);
    bot("two", [msg("m", "x"), END], { status: _ === "draft" ? "draft" : "active", ...extra });
    await say("hi");
    expect(run()).toMatchObject({ status: "failed", end_reason: "start_chatbot_failed" });
    expect(h.sent).toEqual([]);
  });
  it("hands over to the AI agent and gets out of its way", async () => {
    bot("hi", [["ai", "ai_handover", { text: "Ask me anything" }]]);
    await say("hi");
    expect(texts()).toEqual(["Ask me anything"]);
    expect(h.action).toHaveBeenCalledWith(expect.objectContaining({ stepType: "start_ai" }));
    expect((await say("what are your fees")).consumed).toBe(false);
  });
  it("won't interrupt a chatbot the contact is already in", async () => {
    bot("hi", [YESNO(), msg("yes", "a"), msg("no", "b"), END]);
    await say("hi");
    expect(await startFlowForContact({ accountId: A, flowId: "hi", contactId: "c1", conversationId: "conv" })).toMatchObject({ ok: false });
  });
});

describe("WhatsApp Flow step", () => {
  const ask = (extra = {}): Step => ["ask", "send_form", { form_id: "f1", text: "Fill in", button_text: "Open", next_node_key: "thanks", ...extra }];
  const submit = (send_id: string | null, answers: Record<string, string> = { full_name: "Asha K" }) =>
    dispatchInboundToFlows({
      accountId: A, userId: "u", contactId: "c1", conversationId: "conv", isFirstInboundMessage: false,
      message: { kind: "form_reply", send_id, answers, meta_message_id: `m${++n}` },
    });

  it("waits, keeps the answers and goes on", async () => {
    bot("hi", [ask(), msg("thanks", "Thanks {{vars.full_name}}"), END]);
    await say("hi");
    expect(run()).toMatchObject({ status: "active", current_node_key: "ask" });
    expect((await submit("send-1")).consumed).toBe(true);
    expect(texts()).toEqual([undefined, "Thanks Asha K"].map((t) => t ?? "Fill in"));
    expect(run()).toMatchObject({ status: "completed", vars: { full_name: "Asha K" } });
  });
  it.each([
    ["an unknown form", null],
    ["another run's form", "old"],
  ])("isn't moved on, or asked again, by %s", async (_n, id) => {
    bot("hi", [ask(), msg("thanks", "Thanks"), END]);
    await say("hi");
    h.db.tables.wa_form_sends.push({ id: "old", account_id: A, form_id: "f1", flow_run_id: "gone" });
    expect((await submit(id)).consumed).toBe(false);
    expect(run()).toMatchObject({ status: "active", current_node_key: "ask", reprompt_count: 0, vars: {} });
    expect(h.sent).toHaveLength(1);
  });
  it("ignores a second submission once it moved on to a question", async () => {
    bot("hi", [ask({ next_node_key: "q" }), ["q", "collect_input", { prompt_text: "City?", var_key: "city", next_node_key: "end" }], END]);
    await say("hi");
    await submit("send-1");
    expect((await submit("send-1", { full_name: "Other" })).consumed).toBe(false);
    expect(run()).toMatchObject({ current_node_key: "q", vars: { full_name: "Asha K" } });
  });
  it("sends the form again when the customer types instead", async () => {
    bot("hi", [ask(), msg("thanks", "Thanks"), END]);
    await say("hi");
    await say("what is this?");
    expect(h.sent.filter((s) => s.kind === "form")).toHaveLength(2);
    // Either copy counts.
    expect((await submit("send-1")).consumed).toBe(true);
  });
  it("takes the other path for a typed reply when there is one", async () => {
    bot("hi", [ask({ default_next: "human" }), msg("thanks", "Thanks"), msg("human", "One moment"), END]);
    await say("hi");
    await say("call me");
    expect(texts()).toContain("One moment");
  });
  it("fails the run when the form can't be sent", async () => {
    bot("hi", [ask(), msg("thanks", "Thanks"), END]);
    h.refuse = "form";
    await say("hi");
    expect(run().status).toBe("failed");
    expect(errors()).toEqual(["send_form_failed"]);
  });
  it("starts nothing when no chatbot is running", async () => {
    bot("hi", [msg("m", "x"), END]);
    expect((await submit(null)).consumed).toBe(false);
    expect(runs()).toHaveLength(0);
  });
});

describe("catalog, UTM and Google Sheets steps", () => {
  it("sends the catalog and goes on", async () => {
    bot("hi", [["cat", "send_catalog", { mode: "catalog", text: "Hi {{contact.name}}", next_node_key: "m" }], msg("m", "done"), END]);
    await say("hi");
    expect(h.sent[0]).toMatchObject({ kind: "catalog", config: { mode: "catalog", text: "Hi Asha" } });
    expect(run().status).toBe("completed");
  });
  it("keeps where the customer came from", async () => {
    h.db.tables.conversations[0].ad_referral = { source_id: "123", headline: "CA course", source_url: "https://fb.me/x?utm_source=facebook&utm_medium=paid" };
    h.db.tables.messages = [{ id: "1", conversation_id: "conv", sender_type: "customer", content_text: "hi utm_source=poster", created_at: "2026-01-01" }];
    bot("hi", [["u", "collect_utm", { next_node_key: "m" }], msg("m", "{{vars.utm_source}} {{vars.utm_medium}} {{vars.ad_headline}}"), END]);
    await say("hi");
    expect(texts()).toEqual(["poster paid CA course"]);
  });
  const sheet = (extra = {}): Step => ["s", "google_sheet", {
    operation: "find", spreadsheet: "x", match_column: "Phone", match_value: "{{contact.phone}}",
    save: [{ column: "Fee", var_key: "fee" }], next_node_key: "ok", error_next: "bad", ...extra,
  }];
  it("fills in what to look for and keeps what it found", async () => {
    h.sheet.mockResolvedValue({ fee: "500" });
    bot("hi", [sheet(), msg("ok", "Fee {{vars.fee}}"), msg("bad", "Not found"), END]);
    await say("hi");
    expect(h.sheet.mock.calls[0][1]).toMatchObject({ match_value: "+91" });
    expect(texts()).toEqual(["Fee 500"]);
  });
  it.each([["bad", "Not found"], ["", "Fee "]])("goes on when Google fails (error path %j)", async (error_next, text) => {
    h.sheet.mockRejectedValue(new Error("nope"));
    bot("hi", [sheet({ error_next }), msg("ok", "Fee {{vars.fee}}"), msg("bad", "Not found"), END]);
    await say("hi");
    expect(texts()).toEqual([text]);
    expect(errors()).toEqual(["google_sheet_failed"]);
  });
});

it("records what started each chatbot", async () => {
  bot("hi", [["go", "start_flow", { flow_id: "next" }]]);
  bot("next", [msg("m", "Yo"), END]);
  await say("hi");
  const by = (h.db.tables.flow_run_events ?? [])
    .filter((e) => e.event_type === "started")
    .map((e) => (e.payload as { started_by: unknown }).started_by);
  expect(by).toEqual([{ source: "keyword" }, { source: "chatbot", id: "hi", name: "hi" }]);
});
