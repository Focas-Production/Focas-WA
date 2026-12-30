/**
 * Plays a chatbot without sending anything, for the editor's test window.
 * Works on unsaved edits. Reply matching is shared with the real runner;
 * steps that would change data or call out are reported as notes instead.
 */

import type { BuilderNode } from "@/components/flows/shared";
import { hasSingleNext } from "./types";
import type {
  AnswerFormat,
  ConditionNodeConfig,
  FlowFallbackPolicy,
} from "./types";
import { decideFallback } from "./fallback";
import { interpolateUrl, interpolateVars, type PlaceholderValues } from "./interpolate";
import {
  evaluateConditionPredicate,
  isAcceptedAnswer,
  matchReplyId,
  matchTypedOption,
} from "./match";

export type SimItem =
  | {
      kind: "bot";
      text: string;
      options?: { id: string; title: string }[];
      link?: { title: string; url: string };
    }
  | { kind: "customer"; text: string }
  /** `note` is a translation key under Flows.test.notes. */
  | { kind: "note"; note: string; values?: Record<string, string>; node?: BuilderNode };

export interface SimState {
  /** Step waiting for an answer; null once the chatbot has ended. */
  at: string | null;
  vars: Record<string, unknown>;
  reprompts: number;
  items: SimItem[];
}

export interface SimFlow {
  nodes: BuilderNode[];
  entry: string | null;
  policy: FlowFallbackPolicy;
  contact: Record<string, unknown>;
  /** Custom field name → sample value. */
  custom?: Record<string, string>;
  /** form id → its questions, for sample answers. */
  forms?: Map<string, { key: string; label: string }[]>;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Option id of the button that opens a form. */
const FILL_IN = "form";

function prompt(node: BuilderNode, values: PlaceholderValues): SimItem {
  const cfg = node.config;
  if (node.node_type === "collect_input") {
    return { kind: "bot", text: interpolateVars(str(cfg.prompt_text), values) };
  }
  if (node.node_type === "send_form") {
    return {
      kind: "bot",
      text: interpolateVars(str(cfg.text), values),
      options: [{ id: FILL_IN, title: str(cfg.button_text) }],
    };
  }
  const options =
    node.node_type === "send_buttons"
      ? ((cfg.buttons ?? []) as Record<string, unknown>[])
      : ((cfg.sections ?? []) as { rows?: Record<string, unknown>[] }[]).flatMap(
          (s) => s.rows ?? [],
        );
  return {
    kind: "bot",
    text: interpolateVars(str(cfg.text), values),
    options: options.map((o) => ({ id: str(o.reply_id), title: str(o.title) })),
  };
}

function advance(flow: SimFlow, state: SimState, from: string): SimState {
  const byKey = new Map(flow.nodes.map((n) => [n.node_key, n]));
  const items = [...state.items];
  const values: PlaceholderValues = {
    vars: state.vars,
    contact: flow.contact,
    custom: flow.custom,
  };
  const end = (note: string, extra?: Record<string, string>): SimState => ({
    ...state,
    at: null,
    items: [...items, { kind: "note", note, values: extra }],
  });

  let key = from;
  for (let i = 0; i < 64; i += 1) {
    const node = byKey.get(key);
    if (!node) return end("notConnected");
    const cfg = node.config;
    switch (node.node_type) {
      case "send_buttons":
      case "send_list":
      case "send_form":
      case "collect_input":
        return {
          ...state,
          at: key,
          reprompts: 0,
          items: [...items, prompt(node, values)],
        };
      case "end":
        return end("ended");
      case "handoff":
        return end("handoff");
      case "start_flow":
        return end("startFlow");
      case "ai_handover":
        items.push({ kind: "bot", text: interpolateVars(str(cfg.text), values) });
        return end("ai");
      case "condition": {
        const c = cfg as unknown as ConditionNodeConfig;
        const raw =
          c.subject === "var"
            ? state.vars[c.subject_key]
            : c.subject === "contact_field"
              ? flow.contact[c.subject_key]
              : undefined;
        if (c.subject === "tag") items.push({ kind: "note", note: "noTags" });
        key = evaluateConditionPredicate({
          operator: c.operator,
          subjectValue: raw ? String(raw) : undefined,
          configValue: c.value,
        })
          ? c.true_next
          : c.false_next;
        continue;
      }
      case "send_message":
        items.push({ kind: "bot", text: interpolateVars(str(cfg.text), values) });
        break;
      case "send_cta_url":
        items.push({
          kind: "bot",
          text: interpolateVars(str(cfg.text), values),
          link: { title: str(cfg.button_text), url: interpolateUrl(str(cfg.url), values) },
        });
        break;
      case "start":
        break;
      default:
        // Media, templates, delays and everything that touches data.
        items.push({ kind: "note", note: node.node_type, node });
    }
    if (!hasSingleNext(node.node_type) && node.node_type !== "webhook" && node.node_type !== "google_sheet") {
      return end("notConnected");
    }
    key = str(cfg.next_node_key);
  }
  return end("loop");
}

export function startSimulation(flow: SimFlow): SimState {
  return advance(flow, { at: null, vars: {}, reprompts: 0, items: [] }, flow.entry ?? "");
}

export function replyToSimulation(
  flow: SimFlow,
  state: SimState,
  reply: { text: string; optionId?: string },
): SimState {
  const node = flow.nodes.find((n) => n.node_key === state.at);
  if (!node) return state;
  const items: SimItem[] = [...state.items, { kind: "customer", text: reply.text }];
  let vars = state.vars;
  let next: string | null = null;
  let hint = flow.policy.fallback_message;

  if (node.node_type === "collect_input") {
    if (isAcceptedAnswer(reply.text, node.config.validation as AnswerFormat | undefined)) {
      vars = { ...vars, [str(node.config.var_key)]: reply.text.trim() };
      next = str(node.config.next_node_key);
    } else {
      hint = str(node.config.invalid_text) || hint;
    }
  } else if (node.node_type === "send_form") {
    if (reply.optionId === FILL_IN) {
      const questions = flow.forms?.get(str(node.config.form_id)) ?? [];
      vars = { ...vars, ...Object.fromEntries(questions.map((q) => [q.key, `[${q.label}]`])) };
      next = str(node.config.next_node_key);
    } else {
      next = str(node.config.default_next) || null;
    }
  } else {
    next =
      (reply.optionId
        ? matchReplyId(node, reply.optionId)
        : matchTypedOption(node, reply.text)) ||
      str(node.config.default_next) ||
      null;
  }
  if (next !== null) return advance(flow, { ...state, vars, items }, next);

  const reprompts = state.reprompts + 1;
  const action = decideFallback({ policy: flow.policy, reprompt_count: reprompts });
  if (action.type === "reprompt") {
    const values = { vars, contact: flow.contact, custom: flow.custom };
    if (hint) {
      items.push({ kind: "bot", text: interpolateVars(hint, values) });
    }
    items.push(prompt(node, values));
    return { ...state, reprompts, items };
  }
  if (action.type === "ignore") {
    return { ...state, reprompts, items: [...items, { kind: "note", note: "ignored" }] };
  }
  return {
    ...state,
    at: null,
    items: [...items, { kind: "note", note: action.type === "handoff" ? "handoff" : "ended" }],
  };
}
