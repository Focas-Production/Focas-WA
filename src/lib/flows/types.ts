/**
 * Type definitions for the Flows runtime.
 *
 * These mirror the Supabase schema added in migration 010 (`flows`,
 * `flow_nodes`, `flow_runs`, `flow_run_events`) plus the discriminated
 * unions the engine uses to typecheck node configs.
 *
 * Schema invariants enforced here that the DB CHECK constraints don't:
 *   - Each node_type maps to one config shape — adding a new node_type
 *     requires adding the matching config interface AND extending
 *     `FlowNodeConfig` so the engine's exhaustiveness checks light up.
 *   - Edges live INSIDE the config (each button row / list row carries
 *     `next_node_key`). The DB schema doesn't model this — the
 *     validator (PR #3) catches missing or orphan edges at save time.
 *
 * `next_node_key` is the stable string id stored in `flow_nodes.node_key`,
 * not a UUID, so flows can be cloned / templated without rewriting
 * references in JSONB.
 */

import type { SheetStep } from "@/lib/google/sheets";
import type { CatalogConfig } from "@/lib/whatsapp/catalog";

// ============================================================
// Node configs (discriminated union by node_type)
// ============================================================

export interface StartNodeConfig {
  /** Stable node_key of the first real node to advance to. */
  next_node_key: string;
}

export interface SendMessageNodeConfig {
  /** Plain text sent to the customer; can interpolate {{vars.X}}. */
  text: string;
  /** Auto-advance target after the message lands at Meta. */
  next_node_key: string;
}

export interface SendButtonsNodeConfig {
  text: string;
  /** Optional header / footer lines around the buttons. */
  header_text?: string;
  footer_text?: string;
  /** 1-3 buttons; Meta cap enforced in meta-api validation. */
  buttons: Array<{
    /** Stable id sent back by Meta when this button is tapped. */
    reply_id: string;
    /** Visible label (≤ 20 chars per Meta). */
    title: string;
    /** node_key the runner advances to when this button is tapped. */
    next_node_key: string;
  }>;
  /** Where any other reply leads. Unset → the fallback policy applies. */
  default_next?: string;
}

export interface SendListNodeConfig {
  text: string;
  /** Label of the tap-to-expand button on the message bubble. */
  button_label: string;
  header_text?: string;
  footer_text?: string;
  /** 1-10 rows TOTAL across sections; cap enforced in meta-api. */
  sections: Array<{
    title?: string;
    rows: Array<{
      reply_id: string;
      title: string;
      description?: string;
      next_node_key: string;
    }>;
  }>;
  /** Where any other reply leads. Unset → the fallback policy applies. */
  default_next?: string;
}

/**
 * Sends a single image / video / document via WhatsApp, then
 * auto-advances. The media file is uploaded to the `flow-media`
 * Supabase Storage bucket by the builder; `media_url` is the public
 * URL Meta fetches at send time.
 *
 * Why one node with a `media_type` discriminator (rather than three
 * separate node types): Meta's send-side payload differs only in the
 * top-level key (`image` / `video` / `document`) and the
 * filename-on-document quirk. Modeling three node types would triple
 * the builder forms, engine cases, and add-menu entries for no
 * meaningful behavioural difference.
 */
export interface SendMediaNodeConfig {
  media_type: "image" | "video" | "document";
  /** Public URL Meta will fetch. Uploaded via the builder's file picker. */
  media_url: string;
  /** Optional caption shown under the media (Meta caps at 1024 chars). */
  caption?: string;
  /**
   * Filename shown in the recipient's chat. Documents only — Meta
   * ignores it for image/video. Defaults to the file's original name
   * at upload time; the user can edit it.
   */
  filename?: string;
  /** Auto-advance target after the send lands at Meta. */
  next_node_key: string;
}

export interface HandoffNodeConfig {
  /** Optional internal note written to flow_run_events.payload.note. */
  note?: string;
  /**
   * Optional agent user_id to assign on the conversation when this
   * node fires. Leave unset to flip the status without assignment.
   */
  assign_to?: string;
}

/**
 * Captures the customer's next free-text reply into
 * `flow_runs.vars[var_key]`, then advances. A reply that fails
 * `validation` is asked again under the fallback policy.
 */
export interface CollectInputNodeConfig {
  /** Prompt text sent to the customer before they reply. */
  prompt_text: string;
  /**
   * Key under which to store the captured text in
   * `flow_runs.vars`. Stable identifier — used by downstream
   * `condition` nodes and `handoff` notes via interpolation.
   */
  var_key: string;
  /** What counts as an answer. Defaults to any non-empty text. */
  validation?: AnswerFormat;
  /** Sent before asking again when the answer doesn't fit. */
  invalid_text?: string;
  /** Node to advance to after capture. */
  next_node_key: string;
}

export const ANSWER_FORMATS = ["any", "email", "phone", "number"] as const;
export type AnswerFormat = (typeof ANSWER_FORMATS)[number];

export type ConditionOperator =
  | "equals"
  | "contains"
  | "present"
  | "absent";

export type ConditionSubject = "var" | "tag" | "contact_field";

/**
 * Routes the run based on a predicate over the contact's tags,
 * profile fields, or stored vars. Always auto-advances — no Meta
 * call, no customer-side input.
 */
export interface ConditionNodeConfig {
  subject: ConditionSubject;
  /**
   * For `var`: the key in flow_runs.vars.
   * For `tag`: the tag UUID (matched against contact_tags).
   * For `contact_field`: one of 'name' | 'email' | 'phone' | 'company'.
   */
  subject_key: string;
  operator: ConditionOperator;
  /** Compared against `subject` for `equals`/`contains`. Ignored for `present`/`absent`. */
  value?: string;
  /** Node to advance to when the predicate evaluates true. */
  true_next: string;
  /** Node to advance to when it evaluates false. */
  false_next: string;
}

export interface SetTagNodeConfig {
  mode: "add" | "remove";
  /** Tag UUID. The builder picks from the user's existing tags. */
  tag_id: string;
  next_node_key: string;
}

/** Sends an approved WhatsApp template — the only kind of message that can
 *  go out more than 24 hours after the customer last wrote. */
export interface SendTemplateNodeConfig {
  template_name: string;
  language?: string;
  /** Values for {{1}}, {{2}}, …; each can use {{vars.X}}. */
  variables?: Record<string, string>;
  next_node_key: string;
}

/** Message with one button that opens a web page. */
export interface SendCtaUrlNodeConfig {
  text: string;
  footer_text?: string;
  button_text: string;
  url: string;
  next_node_key: string;
}

export interface UpdateContactNodeConfig {
  /** 'name' | 'email' | 'company' | 'custom:<custom_field_id>' */
  field: string;
  value: string;
  next_node_key: string;
}

export interface AssignNodeConfig {
  mode: "team" | "specific" | "round_robin";
  team_id?: string;
  agent_id?: string;
  next_node_key: string;
}

export interface ChatStatusNodeConfig {
  status: "open" | "pending" | "closed";
  next_node_key: string;
}

/** Opts the contact in to or out of broadcast campaigns. */
export interface SubscriptionNodeConfig {
  mode: "subscribe" | "unsubscribe";
  next_node_key: string;
}

/** One value to send: `name` is what the receiving system calls it. */
export interface WebhookField {
  name: string;
  /** Fixed text and/or placeholders. */
  value: string;
  /** Editor only: typed by hand rather than picked from the list. */
  own_text?: boolean;
}

export interface WebhookNodeConfig {
  method: "GET" | "POST";
  url: string;
  headers?: Array<{ name: string; value: string }>;
  /** What a POST sends: the chosen `fields`, everything known about the
   *  contact, or `body`. Unset on older steps → `webhookBodyMode`. */
  body_mode?: "fields" | "all" | "json";
  /** Sent as a JSON object with POST, added to the address with GET. */
  fields?: WebhookField[];
  /** Hand-written JSON. Empty → everything known about the contact. */
  body?: string;
  /** Values to keep from a JSON response, e.g. `data.order.status`. */
  save?: Array<{ path: string; var_key: string }>;
  next_node_key: string;
  /** Where to go when the request fails. Unset → `next_node_key`. */
  error_next?: string;
}

export interface DelayNodeConfig {
  amount: number;
  unit: "minutes" | "hours" | "days";
  next_node_key: string;
}

/** Ends this run and starts another chatbot, carrying the answers over. */
export interface StartFlowNodeConfig {
  flow_id: string;
}

/** Ends this run and lets the AI agent answer from the next message on. */
export interface AiHandoverNodeConfig {
  text: string;
  /** `ai_agents.id`; empty → the account's general assistant. */
  ai_agent_id?: string;
}

/** Sends a published WhatsApp Flow and waits for it to be filled in. Every
 *  answer is kept as `vars.<question>`. */
export interface SendFormNodeConfig {
  /** `wa_forms.id` */
  form_id: string;
  text: string;
  footer_text?: string;
  button_text: string;
  next_node_key: string;
  /** Where any other reply leads. Unset → the fallback policy applies. */
  default_next?: string;
}

export interface GoogleSheetNodeConfig extends SheetStep {
  next_node_key: string;
  /** Not found, or Google refused. Unset → `next_node_key`. */
  error_next?: string;
}

// Terminal nodes carry no config — they just stop the run.
export type EndNodeConfig = Record<string, never>;

/**
 * Total union — every concrete node_type the engine understands. A new
 * type also needs the DB CHECK constraint widened (see migration 063).
 */
export type FlowNodeConfig =
  | { node_type: "start"; config: StartNodeConfig }
  | { node_type: "send_message"; config: SendMessageNodeConfig }
  | { node_type: "send_buttons"; config: SendButtonsNodeConfig }
  | { node_type: "send_list"; config: SendListNodeConfig }
  | { node_type: "send_media"; config: SendMediaNodeConfig }
  | { node_type: "collect_input"; config: CollectInputNodeConfig }
  | { node_type: "condition"; config: ConditionNodeConfig }
  | { node_type: "set_tag"; config: SetTagNodeConfig }
  | { node_type: "send_template"; config: SendTemplateNodeConfig }
  | { node_type: "send_cta_url"; config: SendCtaUrlNodeConfig }
  | { node_type: "update_contact"; config: UpdateContactNodeConfig }
  | { node_type: "assign"; config: AssignNodeConfig }
  | { node_type: "chat_status"; config: ChatStatusNodeConfig }
  | { node_type: "subscription"; config: SubscriptionNodeConfig }
  | { node_type: "webhook"; config: WebhookNodeConfig }
  | { node_type: "delay"; config: DelayNodeConfig }
  | { node_type: "start_flow"; config: StartFlowNodeConfig }
  | { node_type: "ai_handover"; config: AiHandoverNodeConfig }
  | { node_type: "send_form"; config: SendFormNodeConfig }
  | { node_type: "send_catalog"; config: CatalogConfig & { next_node_key: string } }
  | { node_type: "collect_utm"; config: StartNodeConfig }
  | { node_type: "google_sheet"; config: GoogleSheetNodeConfig }
  | { node_type: "handoff"; config: HandoffNodeConfig }
  | { node_type: "end"; config: EndNodeConfig };

export type FlowNodeType = FlowNodeConfig["node_type"];

/** Steps with exactly one way out, stored as `config.next_node_key`. */
const SINGLE_NEXT: ReadonlySet<string> = new Set<FlowNodeType>([
  "start",
  "send_message",
  "send_media",
  "send_template",
  "send_cta_url",
  "collect_input",
  "set_tag",
  "update_contact",
  "assign",
  "chat_status",
  "subscription",
  "delay",
  "send_catalog",
  "collect_utm",
]);
export function hasSingleNext(nodeType: string): boolean {
  return SINGLE_NEXT.has(nodeType);
}

// ============================================================
// Triggers (matches `flows.trigger_type` + `trigger_config`)
// ============================================================

export interface KeywordTriggerConfig {
  /** One or more keywords. Match is case-insensitive by default. */
  keywords: string[];
  match_type?: "exact" | "contains" | "fuzzy";
  case_sensitive?: boolean;
}

// No knobs in v1 — the trigger has a single semantic. Kept as a type
// alias (not an empty interface) for forward compat without tripping
// the no-empty-object-type lint rule.
export type FirstInboundTriggerConfig = Record<string, never>;

export type FlowTriggerConfig =
  | { trigger_type: "keyword"; config: KeywordTriggerConfig }
  | { trigger_type: "first_inbound_message"; config: FirstInboundTriggerConfig }
  | { trigger_type: "manual"; config: Record<string, never> };

// ============================================================
// DB-row shapes (read by the engine via supabaseAdmin)
// ============================================================

export interface FlowRow {
  id: string;
  /** Account tenancy (NOT NULL post-017). The engine looks up active
   *  flows for inbound dispatch using this field. */
  account_id: string;
  /** Author. Used as a default sender-of-record on engine sends and
   *  preserved on flow_runs for log/audit display. */
  user_id: string;
  name: string;
  description: string | null;
  status: "draft" | "active" | "archived";
  trigger_type: "keyword" | "first_inbound_message" | "manual";
  trigger_config: KeywordTriggerConfig | FirstInboundTriggerConfig | Record<string, unknown>;
  entry_node_id: string | null;
  fallback_policy: FlowFallbackPolicy;
  execution_count: number;
  last_executed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FlowNodeRow {
  id: string;
  flow_id: string;
  node_key: string;
  node_type: FlowNodeType;
  config: Record<string, unknown>;
  position_x: number;
  position_y: number;
  created_at: string;
}

export interface FlowRunRow {
  id: string;
  flow_id: string;
  /** Tenancy. Matches flows.account_id; NOT NULL post-017. */
  account_id: string;
  /** Audit. Matches the parent flow.user_id. */
  user_id: string;
  contact_id: string | null;
  conversation_id: string | null;
  status:
    | "active"
    | "completed"
    | "handed_off"
    | "timed_out"
    | "paused_by_agent"
    | "failed";
  current_node_key: string | null;
  last_prompt_message_id: string | null;
  vars: Record<string, unknown>;
  reprompt_count: number;
  started_at: string;
  last_advanced_at: string;
  ended_at: string | null;
  end_reason: string | null;
  /** Set while parked on a Time Delay step: when to continue. */
  wake_at: string | null;
  /** In memory only — loaded when a step uses {{contact.X}}. */
  contact?: Record<string, unknown>;
  /** In memory only — custom field name → value, for {{custom.X}}. */
  custom?: Record<string, string>;
}

// ============================================================
// Fallback policy (matches flows.fallback_policy JSONB)
// ============================================================

export interface FlowFallbackPolicy {
  /** What to do when the customer reply doesn't match any option. */
  on_unknown_reply: "reprompt" | "handoff" | "ignore";
  /** Max reprompts before applying `on_exhaust`. */
  max_reprompts: number;
  /** Sent before the question is asked again. */
  fallback_message?: string;
  /** Stale-run sweep cutoff. Fractions allow minutes. */
  on_timeout_hours: number;
  /** Sent when the chatbot gives up waiting for a reply. */
  timeout_message?: string;
  /** What to do once max_reprompts has been hit. */
  on_exhaust: "handoff" | "end";
}

export const DEFAULT_FALLBACK_POLICY: FlowFallbackPolicy = {
  on_unknown_reply: "reprompt",
  max_reprompts: 2,
  on_timeout_hours: 24,
  on_exhaust: "handoff",
};

// ============================================================
// Engine input — what `dispatchInboundToFlows` accepts
// ============================================================

/**
 * Normalised view of an inbound message that the runner needs. The
 * webhook lifts this out of the raw Meta payload before invoking the
 * runner; keeps the runner free of any WhatsApp-API specifics.
 */
export type ParsedInbound =
  | {
      kind: "text";
      /** The user's typed message body. */
      text: string;
      /** Meta's `messages[0].id` — used for idempotency. */
      meta_message_id: string;
    }
  | {
      kind: "interactive_reply";
      /** The reply_id of the tapped button or list row. */
      reply_id: string;
      /** The visible title of the tapped option (for logging). */
      reply_title: string;
      meta_message_id: string;
    }
  | {
      /** A filled-in WhatsApp Flow. */
      kind: "form_reply";
      /** `wa_form_sends.id`; null when we can't tell which one it answers. */
      send_id: string | null;
      answers: Record<string, string>;
      meta_message_id: string;
    };

export interface DispatchInboundInput {
  /** Account tenancy key. Drives the lookup of active flows and the
   *  idempotency check for previously-seen inbound message_ids. */
  accountId: string;
  /** Sender-of-record for the bot's outbound prompts on engine
   *  sends. Set by the webhook to the WhatsApp config owner. */
  userId: string;
  contactId: string;
  conversationId: string;
  message: ParsedInbound;
}

export interface DispatchInboundResult {
  /**
   * True iff the runner handled the message — it either advanced an
   * existing run or started a new one matching a flow trigger.
   * Webhook uses this to decide whether to also fire automations.
   */
  consumed: boolean;
  /** For diagnostics / logging — null when not consumed. */
  flow_run_id?: string;
  /** For diagnostics. */
  outcome?:
    | "advanced"
    | "started"
    | "completed"
    | "handed_off"
    | "fallback_fired"
    | "duplicate_inbound_ignored"
    | "no_match";
}

// ============================================================
// Helpers — exhaustiveness assertions
// ============================================================

/**
 * Throws a typed compile-time error if the switch over a discriminated
 * union forgets a case. Used in the engine's node-type switch.
 */
export function assertNever(x: never): never {
  throw new Error(`Unhandled node type: ${JSON.stringify(x)}`);
}
