import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "@/lib/test/memory-db";

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import("@/lib/test/memory-db").memoryDb>,
  sent: [] as string[],
  refuse: false,
}));
vi.mock("./admin-client", () => ({ supabaseAdmin: () => h.db.client }));
vi.mock("./meta-send", () => ({
  engineSendText: async (a: { text: string }) => {
    if (h.refuse) throw new Error("Meta said no");
    h.sent.push(a.text);
    return { whatsapp_message_id: "w" };
  },
}));
vi.mock("@/lib/automations/engine", () => ({}));
vi.mock("@/lib/whatsapp/typing-ack", () => ({ ackInboundWithTyping: vi.fn() }));
vi.mock("@/lib/contacts/tag-events", () => ({}));

import { triggerChatbot } from "./trigger";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [BOT, OTHER, CONV, FOREIGN] = [1, 2, 3, 4].map(id);
const HOUR = 3_600_000;
const wrote = (hoursAgo: number, sender_type = "customer") =>
  h.db.tables.messages.push({ conversation_id: CONV, sender_type, created_at: new Date(Date.now() - hoursAgo * HOUR).toISOString() });
const trigger = (extra = {}) =>
  triggerChatbot({ accountId: "a", flowId: BOT, conversationId: CONV, startedBy: { source: "inbox", id: "u" }, ...extra });

beforeEach(() => {
  h.db = memoryDb();
  h.sent = [];
  h.refuse = false;
  const flow = (fid: string, name: string, account_id = "a", status = "active") => ({ id: fid, name, account_id, status, user_id: "u", entry_node_id: "hello", trigger_type: "keyword", trigger_config: {} });
  h.db.tables.flows = [flow(BOT, "Welcome"), flow(OTHER, "Fees"), flow(FOREIGN, "Theirs", "b")];
  h.db.tables.flow_nodes = [
    { flow_id: BOT, node_key: "hello", node_type: "send_message", config: { text: "Hi", next_node_key: "end" } },
    { flow_id: BOT, node_key: "end", node_type: "end", config: {} },
  ];
  h.db.tables.conversations = [{ id: CONV, account_id: "a", contact_id: "c" }];
  h.db.tables.messages = [];
  h.db.tables.profiles = [{ user_id: "u", account_id: "a", full_name: "Dinesh", name: "Dinesh" }];
});

describe("triggerChatbot", () => {
  it("starts the chatbot and logs who did it", async () => {
    wrote(23.9);
    const { runId } = await trigger();
    expect(h.sent).toEqual(["Hi"]);
    expect(h.db.tables.flow_runs[0]).toMatchObject({ id: runId, contact_id: "c", status: "completed" });
    expect(h.db.tables.flow_run_events[0].payload).toMatchObject({ started_by: { source: "inbox", id: "u", name: "Dinesh" } });
  });
  it.each([
    ["the customer wrote 24 hours ago", () => wrote(24)],
    ["only we wrote since", () => (wrote(30), wrote(1, "agent"), wrote(1, "bot"))],
    ["the customer never wrote", () => {}],
  ])("refuses when %s", async (_n, setup) => {
    setup();
    await expect(trigger()).rejects.toMatchObject({ code: "session_expired", status: 409 });
    expect(h.sent).toEqual([]);
    expect(h.db.tables.flow_runs ?? []).toEqual([]);
  });
  it.each([
    [{ flowId: FOREIGN }, "chatbot_not_found"],
    [{ flowId: "nonsense" }, "chatbot_not_found"],
    [{ accountId: "b", flowId: FOREIGN }, "conversation_not_found"],
    [{ conversationId: "" }, "conversation_not_found"],
  ])("stays inside the account: %j", async (extra, code) => {
    wrote(1);
    await expect(trigger(extra)).rejects.toMatchObject({ code, status: 404 });
  });
  it.each(["draft", "archived"])("refuses a chatbot that is %s", async (status) => {
    wrote(1);
    h.db.tables.flows[0].status = status;
    await expect(trigger()).rejects.toMatchObject({ code: "chatbot_not_active" });
  });
  it("asks before replacing a running chatbot, then does", async () => {
    wrote(1);
    h.db.tables.flow_runs = [{ id: "old", flow_id: OTHER, account_id: "a", contact_id: "c", status: "active", wake_at: "2030-01-01" }];
    await expect(trigger()).rejects.toMatchObject({ code: "chatbot_running", running: "Fees" });
    expect(h.db.tables.flow_runs[0].status).toBe("active");
    await trigger({ replaceRunning: true });
    expect(h.db.tables.flow_runs[0]).toMatchObject({ status: "paused_by_agent", end_reason: "replaced_by_agent", wake_at: null });
    expect(h.sent).toEqual(["Hi"]);
  });
  it("leaves the running chatbot alone when the new one can't start", async () => {
    h.db.tables.flow_runs = [{ id: "old", flow_id: OTHER, account_id: "a", contact_id: "c", status: "active" }];
    await expect(trigger({ replaceRunning: true })).rejects.toMatchObject({ code: "session_expired" });
    expect(h.db.tables.flow_runs[0].status).toBe("active");
  });
  it("reports a message WhatsApp refused", async () => {
    wrote(1);
    h.refuse = true;
    await expect(trigger()).rejects.toMatchObject({ code: "chatbot_failed", status: 502, message: "Meta said no" });
  });
});
