import { describe, expect, it } from "vitest";
import { chatEvents, formatTimeLeft, mergeEvents, type ChatRun } from "./chat-events";

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString();
const run = (extra: Partial<ChatRun> = {}, started_by?: object): ChatRun => ({
  id: "r", status: "completed", started_at: at(1), ended_at: at(5), end_reason: "end_node",
  flows: { name: "Onboarding" }, flow_run_events: [{ payload: { started_by } }], ...extra,
});

describe("chatEvents", () => {
  it("shows start and end with who started it", () => {
    expect(chatEvents([run({}, { source: "rule", name: "tes" })])).toMatchObject([
      { kind: "started", created_at: at(1), chatbot: "Onboarding", startedBy: { source: "rule", name: "tes" } },
      { kind: "finished", created_at: at(5) },
    ]);
  });
  it.each([
    ["completed", "end_node", "finished"],
    ["timed_out", "stale_sweep", "expired"],
    ["handed_off", "handoff_node", "handedOff"],
    ["failed", "send_text_failed", "failed"],
    ["paused_by_agent", "agent_replied", "stoppedByAgent"],
    ["paused_by_agent", "api_message", "stoppedByApi"],
    ["paused_by_agent", "replaced_by_agent", "replaced"],
  ])("%s / %s reads as %s", (status, end_reason, kind) => {
    expect(chatEvents([run({ status, end_reason })])[1].kind).toBe(kind);
  });
  it("has no end while running, and copes with old or odd runs", () => {
    expect(chatEvents([run({ status: "active", ended_at: null, flow_run_events: [], flows: null })])).toMatchObject([{ kind: "started", chatbot: "", startedBy: null }]);
    expect(chatEvents([run({}, { source: "alien", name: 5 })])[0].startedBy).toBeNull();
  });
  it("leaves out what happened before the oldest message shown", () => {
    expect(chatEvents([run()], at(3)).map((e) => e.kind)).toEqual(["finished"]);
  });
});

it("puts events between the messages around them", () => {
  const messages = [0, 1, 4].map((m) => ({ id: `m${m}`, created_at: at(m) }));
  expect(mergeEvents(messages, chatEvents([run()])).map((x) => x.id)).toEqual(["m0", "m1", "r:start", "m4", "r:end"]);
  expect(mergeEvents([], [])).toEqual([]);
});

it.each([
  [278 * 60_000 + 59_000, "04:38"], [24 * 3_600_000, "24:00"], [59_000, "00:00"], [-5, "00:00"],
  [(6 * 24 * 60 + 278) * 60_000, "6d 04:38"], [25 * 3_600_000, "1d 01:00"],
])("formats %d ms as %s", (ms, text) => expect(formatTimeLeft(ms)).toBe(text));
