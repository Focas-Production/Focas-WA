/** Chatbot export files, and turning one back into a draft chatbot. */

import type { FlowNodeRow, FlowRow } from "./types";
import { resolveFallbackPolicy } from "./fallback";

const FORMAT = "wacrm-chatbot";
export const MAX_IMPORT_BYTES = 1024 * 1024;
const MAX_STEPS = 500;

/** Config keys that point at something in one particular account. */
const ACCOUNT_REFS = ["tag_id", "team_id", "agent_id", "flow_id", "ai_agent_id", "form_id"] as const;

const NODE_TYPES = new Set([
  "start", "send_message", "send_buttons", "send_list", "send_media",
  "send_template", "send_cta_url", "collect_input", "condition", "set_tag",
  "update_contact", "assign", "chat_status", "subscription", "webhook",
  "delay", "start_flow", "ai_handover", "send_form", "send_catalog",
  "collect_utm", "google_sheet", "handoff", "end",
]);

export interface ChatbotDraft {
  name: string;
  description: string | null;
  trigger_type: FlowRow["trigger_type"];
  trigger_config: Record<string, unknown>;
  fallback_policy: Record<string, unknown>;
  entry_node_id: string | null;
  nodes: Array<{
    node_key: string;
    node_type: string;
    config: Record<string, unknown>;
    position_x: number;
    position_y: number;
  }>;
}

export function toDraft(
  flow: FlowRow,
  nodes: Pick<FlowNodeRow, "node_key" | "node_type" | "config" | "position_x" | "position_y">[],
): ChatbotDraft {
  return {
    name: flow.name,
    description: flow.description,
    trigger_type: flow.trigger_type,
    trigger_config: flow.trigger_config as Record<string, unknown>,
    fallback_policy: flow.fallback_policy as unknown as Record<string, unknown>,
    entry_node_id: flow.entry_node_id,
    nodes: nodes.map((n) => ({
      node_key: n.node_key,
      node_type: n.node_type,
      config: n.config,
      position_x: n.position_x,
      position_y: n.position_y,
    })),
  };
}

/** Files get shared, and webhook headers usually hold a password or API key,
 *  so their values stay out. Activation asks for them again. */
export function exportFile(draft: ChatbotDraft): string {
  const nodes = draft.nodes.map((n) =>
    n.node_type === "webhook" && Array.isArray(n.config.headers)
      ? {
          ...n,
          config: {
            ...n.config,
            headers: (n.config.headers as { name?: string }[]).map((h) => ({
              name: h.name ?? "",
              value: "",
            })),
          },
        }
      : n,
  );
  return JSON.stringify(
    { format: FORMAT, version: 1, chatbot: { ...draft, nodes } },
    null,
    2,
  );
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks the file's shape. Whether the chatbot is complete is decided when
 *  it's activated, like any other draft. */
export function parseImport(
  data: unknown,
): { ok: true; draft: ChatbotDraft } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!isObject(data) || data.format !== FORMAT || !isObject(data.chatbot)) {
    return bad("This isn't a chatbot file exported from this CRM.");
  }
  if (data.version !== 1) return bad("This file comes from a newer version of the CRM.");
  const c = data.chatbot;
  const name = typeof c.name === "string" ? c.name.trim().slice(0, 200) : "";
  if (!name) return bad("The file has no chatbot name.");
  if (!["keyword", "first_inbound_message", "manual"].includes(c.trigger_type as string)) {
    return bad("The file has an unknown start condition.");
  }
  if (!Array.isArray(c.nodes)) return bad("The file has no steps.");
  if (c.nodes.length > MAX_STEPS) return bad(`A chatbot can have at most ${MAX_STEPS} steps.`);

  const keys = new Set<string>();
  const nodes: ChatbotDraft["nodes"] = [];
  for (const n of c.nodes as unknown[]) {
    if (!isObject(n) || typeof n.node_key !== "string" || !n.node_key) {
      return bad("The file has a step without a key.");
    }
    if (!NODE_TYPES.has(n.node_type as string)) {
      return bad(`The file has an unknown kind of step ("${String(n.node_type).slice(0, 40)}").`);
    }
    if (keys.has(n.node_key)) return bad(`The file has two steps called "${n.node_key}".`);
    keys.add(n.node_key);
    const at = (v: unknown) =>
      typeof v === "number" && Math.abs(v) < 1e6 ? Math.round(v) : 0;
    nodes.push({
      node_key: n.node_key,
      node_type: n.node_type as string,
      config: isObject(n.config) ? n.config : {},
      position_x: at(n.position_x),
      position_y: at(n.position_y),
    });
  }
  return {
    ok: true,
    draft: {
      name,
      description: typeof c.description === "string" ? c.description.slice(0, 2000) : null,
      trigger_type: c.trigger_type as ChatbotDraft["trigger_type"],
      trigger_config: isObject(c.trigger_config) ? c.trigger_config : {},
      fallback_policy: resolveFallbackPolicy(c.fallback_policy) as unknown as Record<string, unknown>,
      entry_node_id:
        typeof c.entry_node_id === "string" && keys.has(c.entry_node_id) ? c.entry_node_id : null,
      nodes,
    },
  };
}

/** Every account-specific id used by the steps. */
export function referencedIds(draft: ChatbotDraft): string[] {
  const ids = draft.nodes.flatMap(({ node_type, config }) => [
    ...ACCOUNT_REFS.map((k) => config[k]),
    node_type === "condition" && config.subject === "tag" ? config.subject_key : null,
    typeof config.field === "string" && config.field.startsWith("custom:")
      ? config.field.slice("custom:".length)
      : null,
  ]);
  return [...new Set(ids.filter((v): v is string => typeof v === "string" && v !== ""))];
}

/** Clear references this account doesn't have, so the editor asks for them. */
export function dropUnknownIds(draft: ChatbotDraft, known: Set<string>): ChatbotDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((n) => {
      const config = { ...n.config };
      for (const key of ACCOUNT_REFS) {
        if (config[key] && !known.has(config[key] as string)) config[key] = "";
      }
      if (n.node_type === "condition" && config.subject === "tag" && !known.has(config.subject_key as string)) {
        config.subject_key = "";
      }
      if (
        typeof config.field === "string" &&
        config.field.startsWith("custom:") &&
        !known.has(config.field.slice("custom:".length))
      ) {
        config.field = "";
      }
      return { ...n, config };
    }),
  };
}
