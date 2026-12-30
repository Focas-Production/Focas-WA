import { describe, expect, it } from "vitest";
import type { BuilderNode } from "@/components/flows/shared";
import { defaultConfigFor } from "@/components/flows/flow-editor-state";
import { applyEdgeConnection, deriveCanvasEdges, outgoingSlots, unlinkNodeReferences } from "./edges";
import { resolveFallbackPolicy } from "./fallback";
import { replyToSimulation, startSimulation, type SimFlow } from "./simulate";
import { dropUnknownIds, exportFile, parseImport, referencedIds, toDraft } from "./transfer";
import type { FlowRow } from "./types";
import { reachableFromEntry, validateFlowForActivation } from "./validate";

const node = (node_key: string, node_type: string, config: Record<string, unknown> = {}) =>
  ({ node_key, node_type, config }) as BuilderNode;
const problems = (...nodes: BuilderNode[]) =>
  validateFlowForActivation(
    { name: "x", trigger_type: "manual", trigger_config: {}, entry_node_id: nodes[0].node_key },
    nodes,
  ).filter((i) => i.severity === "error").map((i) => `${i.node_key}.${i.field ?? "loop"}`);
const end = node("end", "end");

describe("validation of the new steps", () => {
  it.each([
    ["send_template", { template_name: "t", variables: { 1: "x" }, next_node_key: "end" }, ["template_name", "next_node_key"]],
    ["send_cta_url", { text: "t", button_text: "Go", url: "https://a.b/{{vars.x}}", next_node_key: "end" }, ["text", "button_text", "url", "next_node_key"]],
    ["update_contact", { field: "name", value: "x", next_node_key: "end" }, ["value", "next_node_key"]],
    ["assign", { mode: "round_robin", next_node_key: "end" }, ["team_id", "next_node_key"]],
    ["chat_status", { status: "closed", next_node_key: "end" }, ["next_node_key"]],
    ["subscription", { mode: "subscribe", next_node_key: "end" }, ["next_node_key"]],
    ["webhook", { method: "POST", url: "https://a.b", body: '{"n":{{vars.n}},"s":"{{vars.s}}"}', next_node_key: "end" }, ["url", "next_node_key"]],
    ["delay", { amount: 5, unit: "minutes", next_node_key: "end" }, ["next_node_key"]],
    ["start_flow", { flow_id: "f" }, ["flow_id"]],
    ["ai_handover", { text: "hi" }, ["text"]],
  ] as const)("%s", (type, good, missing) => {
    expect(problems(node("a", type, { ...good }), end)).toEqual([]);
    expect(problems(node("a", type, defaultConfigFor(type)), end)).toEqual(missing.map((f) => `a.${f}`));
  });
  it.each([
    ["send_cta_url", { text: "t", button_text: "x".repeat(21), url: "javascript:alert(1)", next_node_key: "end" }, ["a.button_text", "a.url"]],
    ["send_cta_url", { text: "x".repeat(1025), button_text: "Go", url: "https://", next_node_key: "gone" }, ["a.text", "a.url", "a.next_node_key"]],
    ["webhook", { method: "POST", url: "https://a.b", body_mode: "fields", fields: [], next_node_key: "end" }, ["a.fields"]],
    ["webhook", { method: "POST", url: "https://a.b", body_mode: "fields", fields: [{ name: "x", value: "" }, { name: "x", value: "1" }, { name: "", value: "1" }], next_node_key: "end" }, ["a.fields.0.value", "a.fields.1.name", "a.fields.2.name"]],
    ["webhook", { method: "POST", url: "https://a.b", body_mode: "json", body: " ", next_node_key: "end" }, ["a.body"]],
    ["webhook", { method: "GET", url: "https://a.b", fields: [null, { value: 5 }], next_node_key: "end" }, ["a.fields.0.name"]],
    ["webhook", { method: "PUT", url: "ftp://x", next_node_key: "end", error_next: "gone" }, ["a.method", "a.url", "a.error_next"]],
    ["webhook", { method: "POST", url: "https://a.b", body: "{oops", headers: [{ name: "bad name", value: "" }], save: [{ path: "", var_key: "1a" }], next_node_key: "end" }, ["a.body", "a.headers.0.name", "a.headers.0.value", "a.save.0.path", "a.save.0.var_key"]],
    ["delay", { amount: 31, unit: "days", next_node_key: "end" }, ["a.amount"]],
    ["delay", { amount: "", unit: "days", next_node_key: "end" }, ["a.amount"]],
    ["send_template", { template_name: "t", variables: { 1: " " }, next_node_key: "end" }, ["a.variables.1"]],
  ] as const)("rejects bad %s settings", (type, cfg, want) => {
    expect(problems(node("a", type, { ...cfg }), end)).toEqual(want);
  });

  const m = (k: string, next: string) => node(k, "send_message", { text: "x", next_node_key: next });
  it("rejects steps that circle without waiting", () => {
    expect(problems(m("a", "b"), m("b", "c"), m("c", "b"))).toEqual(["b.loop", "c.loop"]);
    expect(problems(m("a", "d"), node("d", "delay", { amount: 1, unit: "minutes", next_node_key: "a" }))).toEqual(["a.loop", "d.loop"]);
  });
  it("allows circles that ask something or can end", () => {
    const ask = node("b", "collect_input", { prompt_text: "?", var_key: "v", next_node_key: "a" });
    expect(problems(m("a", "b"), ask)).toEqual([]);
    const check = node("c", "webhook", { method: "GET", url: "https://a.b", next_node_key: "end", error_next: "d" });
    expect(problems(m("a", "c"), check, node("d", "delay", { amount: 1, unit: "hours", next_node_key: "c" }), end)).toEqual([]);
  });
});

describe("Default and webhook paths", () => {
  const buttons = node("b", "send_buttons", { text: "x", buttons: [{ reply_id: "y", title: "Yes", next_node_key: "end" }], default_next: "other" });
  const hook = node("w", "webhook", { next_node_key: "end", error_next: "other" });
  const other = node("other", "end");
  it("draws, connects and clears them", () => {
    expect(deriveCanvasEdges([buttons, hook, end, other]).map((e) => `${e.source}:${e.sourceHandle}>${e.target}`)).toEqual([
      "b:button:y>end", "b:default>other", "w:next>end", "w:error>other",
    ]);
    expect(outgoingSlots(hook).map((s) => s.id)).toEqual(["next", "error"]);
    expect(applyEdgeConnection(buttons, "default", "end")).toEqual({ default_next: "end" });
    expect(applyEdgeConnection(hook, "error", "end")).toEqual({ error_next: "end" });
    expect(applyEdgeConnection(buttons, "nope", "end")).toBeNull();
    const [b, w] = unlinkNodeReferences([buttons, hook], "other");
    expect(b.config).toMatchObject({ default_next: "", buttons: [{ next_node_key: "end" }] });
    expect(w.config).toMatchObject({ error_next: "", next_node_key: "end" });
  });
  it("counts them as reachable", () => {
    expect([...reachableFromEntry("b", [buttons, other, end])].sort()).toEqual(["b", "end", "other"]);
    expect(reachableFromEntry("w", [hook, other, end]).has("other")).toBe(true);
  });
});

describe("test window", () => {
  const flow = (nodes: BuilderNode[], policy = {}): SimFlow => ({ nodes, entry: nodes[0].node_key, policy: resolveFallbackPolicy(policy), contact: { name: "Asha" } });
  const steps = [
    node("s", "start", { next_node_key: "q" }),
    node("q", "collect_input", { prompt_text: "Hi {{contact.name}}, email?", var_key: "e", validation: "email", invalid_text: "Not an email", next_node_key: "c" }),
    node("c", "condition", { subject: "var", subject_key: "e", operator: "contains", value: "vip", true_next: "end", false_next: "b" }),
    node("b", "send_buttons", { text: "{{vars.e}} ok?", buttons: [{ reply_id: "y", title: "Yes", next_node_key: "d" }], default_next: "end" }),
    node("d", "delay", { amount: 1, unit: "days", next_node_key: "ai" }),
    node("ai", "ai_handover", { text: "Ask away" }),
    end,
  ];
  const say = (items: ReturnType<typeof startSimulation>["items"]) => items.map((i) => (i.kind === "note" ? `(${i.note})` : i.text));
  it("plays the whole conversation", () => {
    const f = flow(steps);
    let s = startSimulation(f);
    s = replyToSimulation(f, s, { text: "nope" });
    s = replyToSimulation(f, s, { text: "a@b.co" });
    s = replyToSimulation(f, s, { text: "Yes", optionId: "y" });
    expect(say(s.items)).toEqual(["Hi Asha, email?", "nope", "Not an email", "Hi Asha, email?", "a@b.co", "a@b.co ok?", "Yes", "(delay)", "Ask away", "(ai)"]);
    expect(s.at).toBeNull();
  });
  it("gives up after the allowed tries", () => {
    const f = flow(steps, { max_reprompts: 0, on_exhaust: "end" });
    const s = replyToSimulation(f, startSimulation(f), { text: "x" });
    expect(s.at).toBeNull();
    expect(say(s.items).at(-1)).toBe("(ended)");
  });
  it("survives unfinished and circular chatbots", () => {
    expect(say(startSimulation(flow([node("s", "start")])).items)).toEqual(["(notConnected)"]);
    expect(say(startSimulation({ ...flow([end]), entry: null }).items)).toEqual(["(notConnected)"]);
    expect(say(startSimulation(flow([node("s", "start", { next_node_key: "s" })])).items)).toEqual(["(loop)"]);
  });
});

describe("export and import", () => {
  const row = { name: "Bot", description: null, trigger_type: "manual", trigger_config: {}, fallback_policy: { max_reprompts: 4, fallback_message: "Sorry" }, entry_node_id: "a" } as unknown as FlowRow;
  const at = { position_x: 1, position_y: 2 };
  const nodes = [
    { ...node("a", "set_tag", { tag_id: "t1", next_node_key: "u" }), ...at },
    { ...node("u", "update_contact", { field: "custom:f1", value: "x", next_node_key: "w" }), ...at },
    { ...node("w", "webhook", { url: "https://a.b", headers: [{ name: "Authorization", value: "secret" }] }), ...at },
    { ...node("c", "condition", { subject: "tag", subject_key: "t2" }), ...at },
  ];
  const file = exportFile(toDraft(row, nodes));
  it("round-trips without webhook secrets", () => {
    expect(file).not.toContain("secret");
    const r = parseImport(JSON.parse(file));
    expect(r.ok && r.draft).toMatchObject({ name: "Bot", entry_node_id: "a", fallback_policy: { max_reprompts: 4, fallback_message: "Sorry" } });
    expect(r.ok && r.draft.nodes).toHaveLength(4);
  });
  it("drops references another account doesn't have", () => {
    const draft = toDraft(row, nodes);
    expect(referencedIds(draft)).toEqual(["t1", "f1", "t2"]);
    const cfg = dropUnknownIds(draft, new Set(["t1"])).nodes.map((x) => x.config);
    expect(cfg[0].tag_id).toBe("t1");
    expect(cfg[1].field).toBe("");
    expect(cfg[3].subject_key).toBe("");
  });
  const wrap = (chatbot: unknown, extra = {}) => ({ format: "wacrm-chatbot", version: 1, chatbot, ...extra });
  const ok = { name: "x", trigger_type: "manual", nodes: [] };
  it.each([
    [null], [[]], [{}], [wrap(null)], [wrap(ok, { version: 2 })], [wrap({ ...ok, name: " " })],
    [wrap({ ...ok, trigger_type: "x" })], [wrap({ ...ok, nodes: "x" })], [wrap({ ...ok, nodes: [null] })],
    [wrap({ ...ok, nodes: [{ node_key: "a", node_type: "evil" }] })],
    [wrap({ ...ok, nodes: [{ node_key: "a", node_type: "end" }, { node_key: "a", node_type: "end" }] })],
    [wrap({ ...ok, nodes: Array.from({ length: 501 }, (_, i) => ({ node_key: `${i}`, node_type: "end" })) })],
  ])("refuses bad file %#", (data) => expect(parseImport(data).ok).toBe(false));
});
