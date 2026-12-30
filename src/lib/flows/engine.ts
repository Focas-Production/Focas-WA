/**
 * Flow runner.
 *
 * The single entry point `dispatchInboundToFlows` is called by the
 * WhatsApp webhook on every inbound message *for an account that has
 * opted into the Flows beta*. It decides whether the message belongs
 * to an active conversation flow (advance it) or matches the entry
 * trigger of an active flow (start a new run) — and reports back to
 * the webhook so the webhook knows whether to also fire automations.
 *
 * Architecture in a sentence: the runner walks the customer through
 * a DB-stored node graph, suspending only at nodes that need
 * customer input. Each tap or text reply wakes it back up.
 *
 * What lives here vs elsewhere:
 *   - Pure decision logic (which button matched, where to advance to,
 *     when to fallback) — here.
 *   - DB shape (table reads/writes) — here.
 *   - Meta API calls — `meta-send.ts` (engineSendInteractive*).
 *   - Policy resolution (reprompt vs handoff vs end) — `fallback.ts`.
 *   - Type definitions — `types.ts`.
 *
 * Concurrency model:
 *   - Idempotency on `meta_message_id`: the runner refuses to advance
 *     an active run twice for the same Meta message — protects against
 *     Meta's retries.
 *   - Optimistic UPDATE with `current_node_key` precondition: two
 *     simultaneous taps for the same run collide at the DB layer; the
 *     second is a no-op.
 *   - Partial unique index `idx_one_active_run_per_contact`: two
 *     simultaneous starts for the same contact collide; the second
 *     INSERT raises 23505 and the runner catches & exits.
 */

import { supabaseAdmin } from "./admin-client";
import type { StartedBy } from "./chat-events";
import { matchesKeywords } from "@/lib/automations/keyword-match";
import type { AutomationStepType } from "@/types";
import { ackInboundWithTyping } from "@/lib/whatsapp/typing-ack";
import {
  engineSendCatalog,
  engineSendCtaUrl,
  engineSendForm,
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendMedia,
  engineSendText,
} from "./meta-send";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import { delayMs } from "./delay";
import {
  evaluateConditionPredicate,
  isAcceptedAnswer,
  matchReplyId,
  matchTypedOption,
} from "./match";
import { interpolateUrl, interpolateVars } from "./interpolate";
import { runWebhookStep } from "./webhook";
import { runSingleAction } from "@/lib/automations/engine";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import { removeContactTag } from "@/lib/contacts/tag-write";
import {
  hasSingleNext,
  type CollectInputNodeConfig,
  type ConditionNodeConfig,
  type DispatchInboundInput,
  type DispatchInboundResult,
  type FlowNodeRow,
  type FlowRow,
  type FlowRunRow,
  type ParsedInbound,
  type SendButtonsNodeConfig,
  type GoogleSheetNodeConfig,
  type SendCtaUrlNodeConfig,
  type SendFormNodeConfig,
  type SendListNodeConfig,
  type SendMediaNodeConfig,
  type SendMessageNodeConfig,
  type SendTemplateNodeConfig,
  type SetTagNodeConfig,
  type StartNodeConfig,
  type KeywordTriggerConfig,
  type WebhookNodeConfig,
} from "./types";

import { loadGoogleKey } from "@/lib/google/connection";
import { runSheetStep } from "@/lib/google/sheets";
import { collectUtm } from "./utm";

export { evaluateConditionPredicate, matchReplyId };

// ============================================================
// Pure helpers — extracted so engine.test.ts can exercise them
// without a Supabase / Meta mock.
// ============================================================

/**
 * Case-insensitive contains/exact match against a list of keywords.
 * Used by the trigger evaluator. Stable enough that the v3 builder
 * UI can preview matches by passing canned strings.
 */
export function matchesKeywordTrigger(
  text: string,
  cfg: KeywordTriggerConfig,
): boolean {
  return matchesKeywords(text, cfg);
}

/** Nodes that advance to a next_node_key without waiting for input. */
export function isAutoAdvancing(node_type: string): boolean {
  return (
    node_type === "condition" ||
    node_type === "webhook" ||
    node_type === "google_sheet" ||
    (hasSingleNext(node_type) &&
      node_type !== "collect_input" &&
      node_type !== "delay")
  );
}

/** Nodes that send a prompt and suspend awaiting a customer reply. */
export function isSuspending(node_type: string): boolean {
  return (
    node_type === "send_buttons" ||
    node_type === "send_list" ||
    node_type === "send_form" ||
    node_type === "collect_input"
  );
}

/** Nodes that end the run. */
export function isTerminal(node_type: string): boolean {
  return (
    node_type === "handoff" ||
    node_type === "end" ||
    node_type === "start_flow" ||
    node_type === "ai_handover"
  );
}

// ============================================================
// DB I/O — wrapped in tiny helpers so the dispatch flow stays
// readable. Errors surface as thrown — the entry point catches.
// ============================================================

type AdminClient = ReturnType<typeof supabaseAdmin>;

async function loadActiveRunForContact(
  db: AdminClient,
  accountId: string,
  contactId: string,
): Promise<FlowRunRow | null> {
  // The partial unique index `idx_one_active_run_per_contact` was
  // rebuilt in migration 017 over `(account_id, contact_id)` — so
  // "two active runs for one contact in one account" is impossible
  // by design. But a future migration glitch or manual SQL could
  // create one, and .maybeSingle() throws on >1 row — which would
  // kill dispatch for that contact's webhook entirely. .limit(1) is
  // forgiving: pick the newest, let the cron sweep clean up the
  // stale one.
  const { data, error } = await db
    .from("flow_runs")
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("status", "active")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) {
    console.error("[flows] loadActiveRunForContact error:", error.message);
    return null;
  }
  const rows = (data as FlowRunRow[] | null) ?? [];
  return rows[0] ?? null;
}

async function loadFlow(
  db: AdminClient,
  flowId: string,
): Promise<FlowRow | null> {
  const { data, error } = await db
    .from("flows")
    .select("*")
    .eq("id", flowId)
    .maybeSingle();
  if (error) {
    console.error("[flows] loadFlow error:", error.message);
    return null;
  }
  return (data as FlowRow | null) ?? null;
}

/**
 * Load every node of a flow in one round trip and key them by
 * `node_key`. The advance loop is then in-memory — a 5-node
 * auto-advancing chain costs one SELECT, not five.
 *
 * Returns an empty map on error so the caller can still dispatch
 * cleanly (every subsequent .get() returns undefined → the run
 * fails with node_not_found, same as the old per-node lookup).
 */
async function loadAllNodes(
  db: AdminClient,
  flowId: string,
): Promise<Map<string, FlowNodeRow>> {
  const { data, error } = await db
    .from("flow_nodes")
    .select("*")
    .eq("flow_id", flowId);
  if (error) {
    console.error("[flows] loadAllNodes error:", error.message);
    return new Map();
  }
  const map = new Map<string, FlowNodeRow>();
  for (const row of (data ?? []) as FlowNodeRow[]) {
    map.set(row.node_key, row);
  }
  return map;
}

async function logEvent(
  db: AdminClient,
  flowRunId: string,
  event_type:
    | "started"
    | "node_entered"
    | "message_sent"
    | "reply_received"
    | "fallback_fired"
    | "handoff"
    | "timeout"
    | "error"
    | "completed",
  node_key: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await db.from("flow_run_events").insert({
    flow_run_id: flowRunId,
    event_type,
    node_key,
    payload,
  });
  if (error) {
    // Logging failure is non-fatal — surface but don't throw.
    console.error("[flows] logEvent error:", error.message);
  }
}

/**
 * Idempotency check — has a `reply_received` event with this Meta
 * message_id already been recorded for any of the contact's flow
 * runs? If yes, the inbound is a duplicate (Meta retry) and we
 * exit without re-advancing.
 *
 * Implementation note: scoped to runs belonging to this user/contact
 * so the lookup is cheap (the index on flow_run_events(flow_run_id,
 * event_type) plus the small set of runs per contact).
 */
async function isDuplicateInbound(
  db: AdminClient,
  accountId: string,
  contactId: string,
  metaMessageId: string,
): Promise<boolean> {
  // Fetch ALL run ids for this contact in this account (active +
  // historical). Bounded by how many flows the customer has been
  // through — small.
  const { data: runs } = await db
    .from("flow_runs")
    .select("id")
    .eq("account_id", accountId)
    .eq("contact_id", contactId);
  if (!runs?.length) return false;
  const runIds = runs.map((r) => (r as { id: string }).id);

  const { count } = await db
    .from("flow_run_events")
    .select("id", { count: "exact", head: true })
    .in("flow_run_id", runIds)
    .eq("event_type", "reply_received")
    .filter("payload->>meta_message_id", "eq", metaMessageId);
  return (count ?? 0) > 0;
}

async function findEntryFlow(
  db: AdminClient,
  accountId: string,
  message: ParsedInbound,
  isFirstInbound: boolean,
): Promise<FlowRow | null> {
  // Only text messages can match an entry trigger. Interactive replies
  // are responses to existing prompts; they never start a new flow.
  if (message.kind !== "text") return null;

  // Pull all active flows for this account. Active set is bounded
  // (the builder discourages double-trigger overlap; partial index
  // makes the lookup index-supported).
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", accountId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error || !flows) return null;

  const typed = flows as FlowRow[];
  for (const flow of typed) {
    if (flow.trigger_type === "keyword") {
      if (matchesKeywordTrigger(
        message.text,
        flow.trigger_config as KeywordTriggerConfig,
      )) {
        return flow;
      }
    } else if (flow.trigger_type === "first_inbound_message" && isFirstInbound) {
      return flow;
    }
    // 'manual' triggers do not auto-start from inbound messages.
  }
  return null;
}

// ============================================================
// Node executors — each handles ONE node type. send_buttons and
// send_list also persist `last_prompt_message_id` so the inbox
// thread can quote the prompt the customer is replying to.
// ============================================================

async function sendButtonsAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendButtonsNodeConfig;
  const { whatsapp_message_id } = await engineSendInteractiveButtons({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run),
    headerText: cfg.header_text,
    footerText: cfg.footer_text,
    buttons: cfg.buttons.map((b) => ({ id: b.reply_id, title: b.title })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_buttons",
    whatsapp_message_id,
  });
  // Look up our internal message id so we can stash it on the run.
  // Cheap — indexed on `messages.message_id`.
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function sendListAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendListNodeConfig;
  const { whatsapp_message_id } = await engineSendInteractiveList({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run),
    buttonLabel: cfg.button_label,
    headerText: cfg.header_text,
    footerText: cfg.footer_text,
    sections: cfg.sections.map((s) => ({
      title: s.title,
      rows: s.rows.map((r) => ({
        id: r.reply_id,
        title: r.title,
        description: r.description,
      })),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_list",
    whatsapp_message_id,
  });
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function executeHandoff(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as { assign_to?: string; note?: string };
  const convUpdate: Record<string, unknown> = {
    status: "pending",
    updated_at: new Date().toISOString(),
  };
  if (cfg.assign_to) convUpdate.assigned_agent_id = cfg.assign_to;
  if (run.conversation_id) {
    await db
      .from("conversations")
      .update(convUpdate)
      .eq("id", run.conversation_id);
  }
  await logEvent(db, run.id, "handoff", node.node_key, {
    note: cfg.note ?? null,
    assigned_to: cfg.assign_to ?? null,
  });
  await endRun(db, run.id, "handed_off", "handoff_node");
}

/**
 * Resolve a condition node's subject value from DB / run state, then
 * call the pure `evaluateConditionPredicate`. Splits out so the
 * predicate itself stays unit-testable without a Supabase mock.
 *
 * Subject sources:
 *   - `var` → `flow_runs.vars[subject_key]` (captured by collect_input
 *     or http_fetch in v2).
 *   - `tag` → present iff `contact_tags(contact_id, tag_id)` exists.
 *     `subject_key` IS the tag UUID; the SELECT returns 1 row or 0.
 *   - `contact_field` → one of name/email/phone/company on `contacts`.
 */
async function evaluateConditionNode(
  db: AdminClient,
  run: FlowRunRow,
  cfg: ConditionNodeConfig,
): Promise<boolean> {
  let subjectValue: string | undefined;
  if (cfg.subject === "var") {
    const v = run.vars[cfg.subject_key];
    subjectValue = typeof v === "string" ? v : v === undefined ? undefined : String(v);
  } else if (cfg.subject === "tag") {
    const { count } = await db
      .from("contact_tags")
      .select("contact_id", { count: "exact", head: true })
      .eq("contact_id", run.contact_id!)
      .eq("tag_id", cfg.subject_key);
    // For tags, "present" really is the only meaningful test — the
    // `present`/`absent` operators are the natural fit. equals/contains
    // against a tag UUID would still work mechanically (compare its
    // existence to the value).
    subjectValue = (count ?? 0) > 0 ? cfg.subject_key : undefined;
  } else {
    const ALLOWED = ["name", "email", "phone", "company"] as const;
    type AllowedField = (typeof ALLOWED)[number];
    if (!ALLOWED.includes(cfg.subject_key as AllowedField)) {
      throw new Error(`unsupported contact_field: ${cfg.subject_key}`);
    }
    const { data } = await db
      .from("contacts")
      .select(cfg.subject_key)
      .eq("id", run.contact_id!)
      .maybeSingle();
    const raw = (data as Record<string, unknown> | null)?.[cfg.subject_key];
    subjectValue = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  }
  return evaluateConditionPredicate({
    operator: cfg.operator,
    subjectValue,
    configValue: cfg.value,
  });
}

async function sendFormAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as unknown as SendFormNodeConfig;
  const { whatsapp_message_id } = await engineSendForm({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    formId: cfg.form_id,
    flowRunId: run.id,
    bodyText: interpolateVars(cfg.text, run),
    footerText: cfg.footer_text || undefined,
    buttonText: cfg.button_text,
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_form",
    whatsapp_message_id,
  });
}

/** Keep values for later steps, in the database and in memory. */
async function saveVars(
  db: AdminClient,
  run: FlowRunRow,
  values: Record<string, unknown>,
): Promise<void> {
  if (Object.keys(values).length === 0) return;
  const vars = { ...run.vars, ...values };
  const { error } = await db.from("flow_runs").update({ vars }).eq("id", run.id);
  if (error) throw new Error(error.message);
  run.vars = vars;
}

/** The ad and utm_ values behind this chat. */
async function findUtm(db: AdminClient, run: FlowRunRow): Promise<Record<string, string>> {
  const [chat, messages] = await Promise.all([
    db.from("conversations").select("ad_referral").eq("id", run.conversation_id!).maybeSingle(),
    db
      .from("messages")
      .select("content_text")
      .eq("conversation_id", run.conversation_id!)
      .eq("sender_type", "customer")
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  const error = chat.error ?? messages.error;
  if (error) throw new Error(error.message);
  return collectUtm(
    ((messages.data ?? []) as { content_text: string | null }[]).map((m) => m.content_text ?? "").reverse(),
    (chat.data as { ad_referral?: Record<string, unknown> } | null)?.ad_referral ?? null,
  );
}

/** Load the contact when any step of this chatbot mentions it. */
async function attachContact(
  db: AdminClient,
  run: FlowRunRow,
  nodes: Map<string, FlowNodeRow>,
): Promise<void> {
  if (run.contact || !run.contact_id) return;
  const mentions = (what: RegExp) =>
    [...nodes.values()].some(
      // A webhook can send everything about the contact without naming it.
      (n) => n.node_type === "webhook" || what.test(JSON.stringify(n.config)),
    );
  if (!mentions(/\{\{\s*(contact|custom)\./)) return;
  const { data } = await db
    .from("contacts")
    .select("id, name, phone, email, company")
    .eq("id", run.contact_id)
    .eq("account_id", run.account_id)
    .maybeSingle();
  run.contact = (data as Record<string, unknown> | null) ?? undefined;
  if (!run.contact || !mentions(/\{\{\s*custom\./)) return;
  const { data: rows } = await db
    .from("contact_custom_values")
    .select("value, custom_fields(field_name)")
    .eq("contact_id", run.contact_id);
  run.custom = Object.fromEntries(
    ((rows ?? []) as unknown as {
      value: string | null;
      custom_fields: { field_name: string } | null;
    }[]).flatMap((r) => (r.custom_fields ? [[r.custom_fields.field_name, r.value ?? ""]] : [])),
  );
}

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** A step the customer can't go on without failed: record why and stop. */
async function failRun(
  db: AdminClient,
  run: FlowRunRow,
  nodeKey: string,
  reason: string,
  err: unknown,
): Promise<{ outcome: "completed" }> {
  await logEvent(db, run.id, "error", nodeKey, { reason, detail: errorText(err) });
  await endRun(db, run.id, "failed", reason);
  return { outcome: "completed" };
}

/**
 * Steps that do the same job as a rule action, and how to phrase them as one.
 */
function asRuleAction(
  node: FlowNodeRow,
): { stepType: AutomationStepType; config: Record<string, unknown> } | null {
  switch (node.node_type) {
    case "update_contact":
      return { stepType: "update_contact_field", config: node.config };
    case "assign":
      return { stepType: "assign_conversation", config: node.config };
    default:
      return null;
  }
}

async function setChatStatus(
  db: AdminClient,
  run: FlowRunRow,
  status: string,
): Promise<void> {
  const { error } = await db
    .from("conversations")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", run.conversation_id!)
    .eq("account_id", run.account_id);
  if (error) throw new Error(error.message);
}

async function setSubscription(
  db: AdminClient,
  run: FlowRunRow,
  subscribed: boolean,
): Promise<void> {
  const { error } = await db
    .from("contacts")
    .update({ allow_campaign: subscribed, updated_at: new Date().toISOString() })
    .eq("id", run.contact_id!)
    .eq("account_id", run.account_id);
  if (error) throw new Error(error.message);
}

/** How long the cron gets to continue a run after its delay. */
const WAKE_GRACE_MS = 2 * 60_000;

/** Chatbots started by chatbots without the customer saying anything. */
const MAX_CHAINED_FLOWS = 5;
const CHAIN_VAR = "_chained_flows";

async function endRun(
  db: AdminClient,
  runId: string,
  status: "completed" | "handed_off" | "timed_out" | "failed",
  reason: string,
): Promise<void> {
  await db
    .from("flow_runs")
    .update({
      status,
      ended_at: new Date().toISOString(),
      end_reason: reason,
    })
    .eq("id", runId);
}

// ============================================================
// The synchronous advance loop. Walks through auto-advance nodes
// until it hits one that suspends (send_buttons/send_list) or
// terminates (handoff/end). Each suspending node persists the
// new current_node_key before returning.
// ============================================================

async function advanceFromNodeKey(
  db: AdminClient,
  run: FlowRunRow,
  startNodeKey: string,
  nodes: Map<string, FlowNodeRow>,
): Promise<{ outcome: "advanced" | "completed" | "handed_off" }> {
  await attachContact(db, run, nodes);
  let currentKey: string | null = startNodeKey;
  // Defensive cap — if a flow has a cycle (which the validator
  // SHOULD catch but doesn't yet in v1), we bail rather than loop.
  for (let safety = 0; safety < 64; safety += 1) {
    if (!currentKey) {
      await logEvent(db, run.id, "error", null, {
        reason: "next_node_key was null mid-advance",
      });
      await endRun(db, run.id, "failed", "missing_next_node");
      return { outcome: "completed" };
    }
    const node: FlowNodeRow | null = nodes.get(currentKey) ?? null;
    if (!node) {
      await logEvent(db, run.id, "error", currentKey, {
        reason: "node_not_found",
      });
      await endRun(db, run.id, "failed", "node_not_found");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "node_entered", node.node_key, {
      node_type: node.node_type,
    });

    if (node.node_type === "start") {
      currentKey = (node.config as unknown as StartNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "send_message") {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.text, run),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_message",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_text_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_text_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_media") {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendMedia({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          kind: cfg.media_type,
          link: cfg.media_url,
          caption: cfg.caption
            ? interpolateVars(cfg.caption, run)
            : undefined,
          filename: cfg.filename,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_media",
          media_type: cfg.media_type,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_media_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_media_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "collect_input") {
      // Send the prompt and suspend. Customer's next TEXT reply will
      // wake us up via handleReplyForActiveRun's collect_input branch.
      const cfg = node.config as unknown as CollectInputNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "collect_input",
          whatsapp_message_id,
        });
        const { data: msg } = await db
          .from("messages")
          .select("id")
          .eq("message_id", whatsapp_message_id)
          .maybeSingle();
        await db
          .from("flow_runs")
          .update({
            last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
          })
          .eq("id", run.id);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_input_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "collect_input_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "condition") {
      const cfg = node.config as unknown as ConditionNodeConfig;
      let branch: "true" | "false";
      try {
        branch = (await evaluateConditionNode(db, run, cfg))
          ? "true"
          : "false";
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "condition_evaluation_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "condition_evaluation_failed");
        return { outcome: "completed" };
      }
      currentKey =
        branch === "true" ? cfg.true_next : cfg.false_next;
      await logEvent(db, run.id, "node_entered", node.node_key, {
        condition_result: branch,
        advancing_to: currentKey,
      });
      continue;
    }
    if (node.node_type === "set_tag") {
      const cfg = node.config as unknown as SetTagNodeConfig;
      try {
        if (cfg.mode === "add") {
          await addContactTagAndDispatch({
            db,
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
            context: {
              conversation_id: run.conversation_id ?? undefined,
              vars: run.vars,
            },
          });
        } else {
          await removeContactTag(db, {
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
          });
        }
      } catch (err) {
        // Non-fatal — log + advance. A tag-write failure shouldn't
        // strand the customer mid-flow.
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "set_tag_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_template") {
      const cfg = node.config as unknown as SendTemplateNodeConfig;
      try {
        const detail = await runSingleAction({
          accountId: run.account_id,
          userId: run.user_id,
          contactId: run.contact_id!,
          conversationId: run.conversation_id!,
          stepType: "send_template",
          config: {
            ...cfg,
            variables: Object.fromEntries(
              Object.entries(cfg.variables ?? {}).map(([k, v]) => [
                k,
                interpolateVars(v, run),
              ]),
            ),
          },
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_template",
          detail,
        });
      } catch (err) {
        return failRun(db, run, node.node_key, "send_template_failed", err);
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_cta_url") {
      const cfg = node.config as unknown as SendCtaUrlNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendCtaUrl({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          bodyText: interpolateVars(cfg.text, run),
          footerText: cfg.footer_text || undefined,
          buttonText: cfg.button_text,
          url: interpolateUrl(cfg.url, run),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_cta_url",
          whatsapp_message_id,
        });
      } catch (err) {
        return failRun(db, run, node.node_key, "send_cta_url_failed", err);
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (
      node.node_type === "update_contact" ||
      node.node_type === "assign" ||
      node.node_type === "chat_status" ||
      node.node_type === "subscription"
    ) {
      try {
        const action = asRuleAction(node);
        if (action) {
          const config = { ...action.config };
          if (typeof config.value === "string") {
            config.value = interpolateVars(config.value, run);
          }
          await runSingleAction({
            accountId: run.account_id,
            userId: run.user_id,
            contactId: run.contact_id!,
            conversationId: run.conversation_id!,
            stepType: action.stepType,
            config,
          });
          // Later steps should see the new contact details.
          if (node.node_type === "update_contact") {
            run.contact = undefined;
            await attachContact(db, run, nodes);
          }
        } else if (node.node_type === "chat_status") {
          await setChatStatus(db, run, String(node.config.status));
        } else {
          await setSubscription(db, run, node.config.mode === "subscribe");
        }
      } catch (err) {
        // Same as set_tag: our own bookkeeping failing shouldn't leave the
        // customer without an answer.
        await logEvent(db, run.id, "error", node.node_key, {
          reason: `${node.node_type}_failed`,
          detail: errorText(err),
        });
      }
      currentKey = node.config.next_node_key as string;
      continue;
    }
    if (node.node_type === "webhook") {
      const cfg = node.config as unknown as WebhookNodeConfig;
      let next = cfg.next_node_key;
      try {
        const result = await runWebhookStep(cfg, {
          vars: run.vars,
          contact: run.contact,
          custom: run.custom,
          conversationId: run.conversation_id,
        });
        await saveVars(db, run, result.vars);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "webhook_failed",
          detail: errorText(err),
        });
        next = cfg.error_next || cfg.next_node_key;
      }
      currentKey = next;
      continue;
    }
    if (node.node_type === "google_sheet") {
      const cfg = node.config as unknown as GoogleSheetNodeConfig;
      let next = cfg.next_node_key;
      try {
        const kept = await runSheetStep(await loadGoogleKey(db, run.account_id), {
          ...cfg,
          match_value: interpolateVars(cfg.match_value, run),
          values: (cfg.values ?? []).map((v) => ({
            ...v,
            value: interpolateVars(v.value, run),
          })),
        });
        await saveVars(db, run, kept);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "google_sheet_failed",
          detail: errorText(err),
        });
        next = cfg.error_next || cfg.next_node_key;
      }
      currentKey = next;
      continue;
    }
    if (node.node_type === "collect_utm") {
      try {
        await saveVars(db, run, await findUtm(db, run));
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_utm_failed",
          detail: errorText(err),
        });
      }
      currentKey = node.config.next_node_key as string;
      continue;
    }
    if (node.node_type === "send_catalog") {
      try {
        const { whatsapp_message_id } = await engineSendCatalog({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          config: { ...node.config, text: interpolateVars(node.config.text as string, run) },
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_catalog",
          whatsapp_message_id,
        });
      } catch (err) {
        return failRun(db, run, node.node_key, "send_catalog_failed", err);
      }
      currentKey = node.config.next_node_key as string;
      continue;
    }
    if (node.node_type === "send_form") {
      try {
        await sendFormAndSuspend(db, run, node);
      } catch (err) {
        return failRun(db, run, node.node_key, "send_form_failed", err);
      }
      if (!(await advanceCurrentNodeKey(db, run.id, run.current_node_key, node.node_key))) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "delay") {
      const ms = delayMs(node.config);
      if (ms === null) {
        currentKey = node.config.next_node_key as string;
        continue;
      }
      const parked = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
        new Date(Date.now() + ms).toISOString(),
      );
      if (!parked) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "start_flow") {
      const chained = Number(run.vars[CHAIN_VAR] ?? 0) + 1;
      if (chained > MAX_CHAINED_FLOWS) {
        return failRun(
          db,
          run,
          node.node_key,
          "too_many_chained_chatbots",
          "chatbots keep starting each other",
        );
      }
      // One active run per contact: this one ends before the next starts.
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "started_another_chatbot");
      const started = await startFlowForContact({
        accountId: run.account_id,
        flowId: String(node.config.flow_id ?? ""),
        contactId: run.contact_id!,
        conversationId: run.conversation_id!,
        vars: { ...run.vars, [CHAIN_VAR]: chained },
        startedBy: { source: "chatbot", id: run.flow_id, name: (await loadFlow(db, run.flow_id))?.name },
      });
      if (!started.ok) {
        return failRun(
          db,
          run,
          node.node_key,
          "start_chatbot_failed",
          started.error,
        );
      }
      return { outcome: "completed" };
    }
    if (node.node_type === "ai_handover") {
      try {
        const text = interpolateVars(node.config.text as string, run);
        if (text.trim()) {
          const { whatsapp_message_id } = await engineSendText({
            accountId: run.account_id,
            userId: run.user_id,
            conversationId: run.conversation_id!,
            contactId: run.contact_id!,
            text,
          });
          await logEvent(db, run.id, "message_sent", node.node_key, {
            node_type: "ai_handover",
            whatsapp_message_id,
          });
        }
        await runSingleAction({
          accountId: run.account_id,
          userId: run.user_id,
          contactId: run.contact_id!,
          conversationId: run.conversation_id!,
          stepType: "start_ai",
          config: { ai_agent_id: node.config.ai_agent_id },
        });
      } catch (err) {
        return failRun(db, run, node.node_key, "ai_handover_failed", err);
      }
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "handed_to_ai");
      return { outcome: "completed" };
    }
    if (node.node_type === "send_buttons") {
      // Without the catch a refused send left the run active with nothing
      // on the customer's screen, blocking every chatbot until the timeout.
      try {
        await sendButtonsAndSuspend(db, run, node);
      } catch (err) {
        return failRun(db, run, node.node_key, "send_buttons_failed", err);
      }
      // Persist the new current_node_key via optimistic UPDATE.
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_list") {
      try {
        await sendListAndSuspend(db, run, node);
      } catch (err) {
        return failRun(db, run, node.node_key, "send_list_failed", err);
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "handoff") {
      await executeHandoff(db, run, node);
      return { outcome: "handed_off" };
    }
    if (node.node_type === "end") {
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "end_node");
      return { outcome: "completed" };
    }
    // Unknown node type — shouldn't happen given the CHECK constraint.
    await logEvent(db, run.id, "error", node.node_key, {
      reason: `unknown_node_type:${node.node_type}`,
    });
    await endRun(db, run.id, "failed", "unknown_node_type");
    return { outcome: "completed" };
  }
  // Safety break — log + fail.
  await logEvent(db, run.id, "error", currentKey, {
    reason: "advance_loop_safety_break",
  });
  await endRun(db, run.id, "failed", "advance_loop_overflow");
  return { outcome: "completed" };
}

/**
 * Optimistic UPDATE — only advance current_node_key when it matches
 * the value we read at the top of dispatch. If another webhook beat
 * us, the row's pointer has already moved and our UPDATE returns
 * zero rows; we treat that as a no-op and let the other run continue.
 */
async function advanceCurrentNodeKey(
  db: AdminClient,
  runId: string,
  expectedOldKey: string | null,
  newKey: string,
  wakeAt: string | null = null,
): Promise<boolean> {
  // PostgREST: when expectedOldKey is null we can't `.eq` (would match
  // any row); use `.is('current_node_key', null)` instead.
  let q = db
    .from("flow_runs")
    .update({
      current_node_key: newKey,
      last_advanced_at: new Date().toISOString(),
      wake_at: wakeAt,
    })
    .eq("id", runId)
    .eq("status", "active");
  if (expectedOldKey === null) {
    q = q.is("current_node_key", null);
  } else {
    q = q.eq("current_node_key", expectedOldKey);
  }
  const { data, error } = await q.select("id");
  if (error) {
    console.error("[flows] advanceCurrentNodeKey error:", error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

// ============================================================
// Public entry point — the webhook calls this on every inbound.
// ============================================================

export async function dispatchInboundToFlows(
  input: DispatchInboundInput & { isFirstInboundMessage: boolean },
): Promise<DispatchInboundResult> {
  const db = supabaseAdmin();
  try {
    const activeRun = await loadActiveRunForContact(
      db,
      input.accountId,
      input.contactId,
    );

    // Idempotency — only matters if there's already a run for this
    // contact. For new runs, the partial unique index catches duplicate
    // starts at INSERT time.
    if (activeRun) {
      // Parked on a Time Delay: nothing was asked, so this message isn't
      // an answer. Leave it to the rules, AI or an agent.
      if (activeRun.wake_at) {
        return { consumed: false, flow_run_id: activeRun.id, outcome: "no_match" };
      }
      const nodes = await loadAllNodes(db, activeRun.flow_id);
      // The delay just ended and the cron is sending what comes next. Only
      // step in when that has clearly been cut short (e.g. a restart).
      if (
        nodes.get(activeRun.current_node_key ?? "")?.node_type === "delay" &&
        Date.now() - Date.parse(activeRun.last_advanced_at) < WAKE_GRACE_MS
      ) {
        return { consumed: false, flow_run_id: activeRun.id, outcome: "no_match" };
      }
      // A form can be sent in long after the chatbot moved on, and one from
      // another chatbot answers nothing here.
      if (
        input.message.kind === "form_reply" &&
        !(await answersRun(db, input.message, activeRun, nodes))
      ) {
        return { consumed: false, flow_run_id: activeRun.id, outcome: "no_match" };
      }
      const dupe = await isDuplicateInbound(
        db,
        input.accountId,
        input.contactId,
        input.message.meta_message_id,
      );
      if (dupe) {
        return {
          consumed: true,
          flow_run_id: activeRun.id,
          outcome: "duplicate_inbound_ignored",
        };
      }
      // The run WILL consume this message — light "typing…" (and blue
      // ticks) on the customer's phone before we compute + send the
      // reply, so the bot feels like a human typing rather than dead
      // air. Awaited: the ack must reach Meta before the reply send
      // dismisses it. Best-effort inside — never throws.
      await ackInboundWithTyping(db, {
        accountId: input.accountId,
        inboundMessageId: input.message.meta_message_id,
      });
      return handleReplyForActiveRun(db, activeRun, input.message, nodes);
    }

    // No active run → look for a flow whose entry trigger matches.
    const flow = await findEntryFlow(
      db,
      input.accountId,
      input.message,
      input.isFirstInboundMessage,
    );
    if (!flow || !flow.entry_node_id) {
      return { consumed: false, outcome: "no_match" };
    }
    // Entry trigger matched → a new run starts and its first node will
    // reply. Same pre-reply typing ack as the active-run branch above.
    await ackInboundWithTyping(db, {
      accountId: input.accountId,
      inboundMessageId: input.message.meta_message_id,
    });
    const nodes = await loadAllNodes(db, flow.id);
    return startNewRun(db, flow, input, nodes, {}, {
      source: flow.trigger_type === "keyword" ? "keyword" : "first_message",
    });
  } catch (err) {
    console.error(
      "[flows] dispatchInboundToFlows threw:",
      err instanceof Error ? err.message : err,
    );
    return { consumed: false, outcome: "no_match" };
  }
}

/**
 * Start a flow for a contact on request (an automation's "Start chatbot"
 * step) rather than from an inbound trigger. Refuses when the contact is
 * already inside a flow — one active run per contact is a DB invariant.
 */
export async function startFlowForContact(args: {
  accountId: string;
  flowId: string;
  contactId: string;
  conversationId: string;
  inboundMessageId?: string;
  /** Answers carried over from the chatbot that started this one. */
  vars?: Record<string, unknown>;
  /** Who or what started it, for the log and the line in the chat. */
  startedBy?: StartedBy;
}): Promise<{ ok: true; runId: string } | { ok: false; error: string; busy?: boolean }> {
  const db = supabaseAdmin();
  const flow = await loadFlow(db, args.flowId);
  if (!flow || flow.account_id !== args.accountId) {
    return { ok: false, error: "the chatbot was deleted" };
  }
  if (flow.status !== "active" || !flow.entry_node_id) {
    return { ok: false, error: `the chatbot "${flow.name}" is not active` };
  }
  const nodes = await loadAllNodes(db, flow.id);
  const result = await startNewRun(
    db,
    flow,
    {
      accountId: args.accountId,
      userId: flow.user_id,
      contactId: args.contactId,
      conversationId: args.conversationId,
      message: {
        kind: "text",
        text: "",
        meta_message_id: args.inboundMessageId ?? "",
      },
    },
    nodes,
    args.vars,
    args.startedBy,
  );
  if (result.outcome === "duplicate_inbound_ignored") {
    return { ok: false, error: "the contact is already in a chatbot", busy: true };
  }
  return result.consumed && result.flow_run_id
    ? { ok: true, runId: result.flow_run_id }
    : { ok: false, error: "the chatbot could not be started" };
}

/** Whether a filled-in form is the one this run is waiting for. */
async function answersRun(
  db: AdminClient,
  message: Extract<ParsedInbound, { kind: "form_reply" }>,
  run: FlowRunRow,
  nodes: Map<string, FlowNodeRow>,
): Promise<boolean> {
  const node = nodes.get(run.current_node_key ?? "");
  if (node?.node_type !== "send_form" || !message.send_id) return false;
  const { data } = await db
    .from("wa_form_sends")
    .select("form_id, flow_run_id")
    .eq("id", message.send_id)
    .eq("account_id", run.account_id)
    .maybeSingle();
  const sent = data as { form_id: string; flow_run_id: string | null } | null;
  return sent?.flow_run_id === run.id && sent.form_id === node.config.form_id;
}

async function handleReplyForActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  message: ParsedInbound,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  // Note: we intentionally do NOT persist the raw customer text. A
  // `collect_input` prompt that asks "what's your card number?" would
  // otherwise leave the PAN sitting in flow_run_events.payload forever,
  // visible to anyone with access to the runs viewer or the events
  // table. Length is enough for "did they actually reply?" debugging;
  // for the captured value itself, the `node_entered` event already
  // records `captured_key` + `captured_length` after the var is stored.
  await logEvent(db, run.id, "reply_received", run.current_node_key, {
    meta_message_id: message.meta_message_id,
    reply_kind: message.kind,
    reply_id: message.kind === "interactive_reply" ? message.reply_id : null,
    text_length: message.kind === "text" ? message.text.length : null,
  });

  if (!run.current_node_key) {
    // Defensive — a run with status='active' but no current node is
    // malformed. Fail the run rather than spin.
    await endRun(db, run.id, "failed", "active_run_missing_current_node");
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: "no_match",
    };
  }

  const currentNode = nodes.get(run.current_node_key) ?? null;
  if (!currentNode) {
    await endRun(db, run.id, "failed", "current_node_not_found");
    return { consumed: true, flow_run_id: run.id, outcome: "no_match" };
  }

  // Two ways a reply can advance:
  //   1. Interactive button/list tap on a send_buttons/send_list node.
  //   2. Text reply on a collect_input node — capture into vars.
  //
  // Everything else falls through to the fallback policy below.
  let matched: string | null = null;
  let invalidText: string | undefined;
  if (currentNode.node_type === "delay") {
    // The delay is over but continuing was cut short (e.g. a restart).
    matched = (currentNode.config.next_node_key as string) || null;
  } else if (message.kind === "form_reply") {
    // answersRun() already made sure this is the form we asked for.
    await saveVars(db, run, message.answers);
    await logEvent(db, run.id, "node_entered", currentNode.node_key, {
      captured_keys: Object.keys(message.answers),
    });
    matched = (currentNode.config.next_node_key as string) || null;
  } else if (
    message.kind === "interactive_reply" &&
    (currentNode.node_type === "send_buttons" ||
      currentNode.node_type === "send_list")
  ) {
    matched = matchReplyId(currentNode, message.reply_id);
  } else if (message.kind === "text" && currentNode.node_type !== "collect_input") {
    matched = matchTypedOption(currentNode, message.text);
  } else if (
    message.kind === "text" &&
    currentNode.node_type === "collect_input"
  ) {
    const cfg = currentNode.config as unknown as CollectInputNodeConfig;
    const captured = message.text.trim();
    if (captured.length > 0 && !isAcceptedAnswer(captured, cfg.validation)) {
      invalidText = cfg.invalid_text;
    } else if (captured.length > 0 && cfg.var_key) {
      // Persist captured value + reset reprompt count atomically.
      const newVars = { ...run.vars, [cfg.var_key]: captured };
      const { error: capErr } = await db
        .from("flow_runs")
        .update({
          vars: newVars,
          reprompt_count: 0,
        })
        .eq("id", run.id);
      if (!capErr) {
        // Mirror the UPDATE in-memory so downstream interpolation in
        // the advance loop sees the captured var without us having to
        // re-SELECT the whole row.
        run.vars = newVars;
        run.reprompt_count = 0;
        await logEvent(db, run.id, "node_entered", currentNode.node_key, {
          captured_key: cfg.var_key,
          captured_length: captured.length,
        });
        matched = cfg.next_node_key;
      }
    }
  }

  // Buttons and lists can name a step for any other reply.
  matched ||= (currentNode.config.default_next as string | undefined) || null;

  if (matched) {
    // The customer took part, so chained chatbots start counting afresh.
    if (run.vars[CHAIN_VAR] !== undefined) {
      const vars = { ...run.vars };
      delete vars[CHAIN_VAR];
      const { error } = await db.from("flow_runs").update({ vars }).eq("id", run.id);
      if (!error) run.vars = vars;
    }
    // Reset reprompt count on a successful match. Skip the write when
    // already 0 — the collect_input capture branch above already
    // zeroed it, and interactive-reply matches against a fresh run
    // (post-prior-reset) are also already 0. The previous re-read of
    // the whole row was needed only because we weren't mirroring the
    // capture UPDATE into the in-memory `run`; now that we do, the
    // local copy is the source of truth.
    if (run.reprompt_count !== 0) {
      const { error } = await db
        .from("flow_runs")
        .update({ reprompt_count: 0 })
        .eq("id", run.id);
      if (!error) run.reprompt_count = 0;
    }
    const outcome = await advanceFromNodeKey(db, run, matched, nodes);
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: outcome.outcome,
    };
  }

  // No match → fallback. Apply the policy.
  const policy = resolveFallbackPolicy(
    (await loadFlow(db, run.flow_id))?.fallback_policy,
  );
  const newReprompts = run.reprompt_count + 1;
  await db
    .from("flow_runs")
    .update({ reprompt_count: newReprompts })
    .eq("id", run.id);

  const action = decideFallback({ policy, reprompt_count: newReprompts });
  await logEvent(db, run.id, "fallback_fired", run.current_node_key, {
    action: action.type,
    reprompt_count: newReprompts,
  });
  if (action.type === "ignore") {
    // Don't consume — let automations have a shot at it.
    return { consumed: false, flow_run_id: run.id, outcome: "no_match" };
  }
  if (action.type === "reprompt") {
    // Re-send the same prompt. Same node, no current_node_key change.
    try {
      await attachContact(db, run, nodes);
      const target = {
        accountId: run.account_id,
        userId: run.user_id,
        conversationId: run.conversation_id!,
        contactId: run.contact_id!,
      };
      const hint = invalidText?.trim() || policy.fallback_message;
      if (hint) {
        await engineSendText({ ...target, text: interpolateVars(hint, run) });
      }
      if (currentNode.node_type === "send_buttons") {
        await sendButtonsAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "send_list") {
        await sendListAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "send_form") {
        await sendFormAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "collect_input") {
        const cfg = currentNode.config as unknown as CollectInputNodeConfig;
        await engineSendText({
          ...target,
          text: interpolateVars(cfg.prompt_text, run),
        });
      }
    } catch (err) {
      // The original question is still on the customer's screen.
      await logEvent(db, run.id, "error", currentNode.node_key, {
        reason: "reprompt_send_failed",
        detail: errorText(err),
      });
    }
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }
  if (action.type === "handoff") {
    if (run.conversation_id) {
      await db
        .from("conversations")
        .update({ status: "pending", updated_at: new Date().toISOString() })
        .eq("id", run.conversation_id);
    }
    await logEvent(db, run.id, "handoff", run.current_node_key, {
      reason: "fallback_exhausted",
    });
    await endRun(db, run.id, "handed_off", "fallback_exhausted");
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  // action.type === 'end'
  await endRun(db, run.id, "completed", "fallback_exhausted_end");
  return { consumed: true, flow_run_id: run.id, outcome: "completed" };
}

async function startNewRun(
  db: AdminClient,
  flow: FlowRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
  vars: Record<string, unknown> = {},
  startedBy?: StartedBy,
): Promise<DispatchInboundResult> {
  // INSERT — partial unique index `idx_one_active_run_per_contact`
  // catches concurrent inserts with 23505. We catch and return as
  // consumed:true (the parallel webhook handles it).
  const { data: inserted, error: insErr } = await db
    .from("flow_runs")
    .insert({
      flow_id: flow.id,
      // Tenancy: NOT NULL post-017. The partial unique index
      // `idx_one_active_run_per_contact` is over (account_id,
      // contact_id) WHERE status='active', so two accounts sharing
      // a contact phone number each run their own flows independently.
      account_id: flow.account_id,
      // Audit: preserves the flow's author on the run row for log
      // attribution.
      user_id: flow.user_id,
      contact_id: input.contactId,
      conversation_id: input.conversationId,
      status: "active",
      current_node_key: flow.entry_node_id,
      vars,
    })
    .select("*")
    .maybeSingle();
  if (insErr) {
    // 23505 = unique_violation → another webhook is starting the run.
    const msg = insErr.message ?? "";
    if (msg.includes("23505") || msg.includes("duplicate key")) {
      return { consumed: true, outcome: "duplicate_inbound_ignored" };
    }
    console.error("[flows] startNewRun insert error:", insErr.message);
    return { consumed: false, outcome: "no_match" };
  }
  const run = inserted as FlowRunRow;
  await logEvent(db, run.id, "started", flow.entry_node_id, {
    flow_id: flow.id,
    trigger_type: flow.trigger_type,
    meta_message_id: input.message.meta_message_id,
    ...(startedBy && { started_by: startedBy }),
  });
  // Bump the flow's execution counter — used by the builder UI to
  // surface "X runs since activation" on the flow card.
  //
  // Atomic RPC (migration 012) rather than read-modify-write: two
  // concurrent webhooks starting runs for different contacts on the
  // same flow would otherwise both read N and both write N+1, losing
  // a count. Mirrors the automations engine's use of
  // `increment_automation_execution_count` (migration 007).
  const { error: incErr } = await db.rpc("increment_flow_execution_count", {
    p_flow_id: flow.id,
  });
  if (incErr) {
    // Non-fatal — the run itself succeeded; only the counter is off.
    console.error("[flows] execution_count rpc error:", incErr.message);
  }

  // Run the advance loop starting from the entry node.
  const outcome = await advanceFromNodeKey(db, run, flow.entry_node_id!, nodes);
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: outcome.outcome === "advanced" ? "started" : outcome.outcome,
  };
}

/**
 * Continue the runs whose Time Delay is over. Called from the cron routes;
 * claiming each run first makes overlapping calls safe.
 */
export async function wakeDueRuns(budgetMs = 20_000): Promise<number> {
  const db = supabaseAdmin();
  const startedAt = Date.now();
  let woken = 0;
  while (Date.now() - startedAt < budgetMs) {
    const now = new Date().toISOString();
    const { data, error } = await db
      .from("flow_runs")
      .select("*")
      .eq("status", "active")
      .lte("wake_at", now)
      .order("wake_at", { ascending: true })
      .limit(50);
    if (error) {
      console.error("[flows] wakeDueRuns error:", error.message);
      break;
    }
    let claimed = 0;
    for (const run of (data ?? []) as FlowRunRow[]) {
      if (Date.now() - startedAt >= budgetMs) return woken;
      const { data: claim } = await db
        .from("flow_runs")
        // Also restarts the timeout clock, which stood still while waiting.
        .update({ wake_at: null, last_advanced_at: now })
        .eq("id", run.id)
        .eq("status", "active")
        .eq("wake_at", run.wake_at!)
        .select("id")
        .maybeSingle();
      if (!claim) continue;
      claimed += 1;
      try {
        run.wake_at = null;
        const nodes = await loadAllNodes(db, run.flow_id);
        const parkedOn = nodes.get(run.current_node_key ?? "");
        await advanceFromNodeKey(
          db,
          run,
          (parkedOn?.config.next_node_key as string) ?? "",
          nodes,
        );
        woken += 1;
      } catch (err) {
        await failRun(db, run, run.current_node_key ?? "", "wake_failed", err);
      }
    }
    if (claimed === 0) break;
  }
  return woken;
}
