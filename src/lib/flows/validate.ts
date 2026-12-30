/**
 * Save-time validation for flows.
 *
 * Run before activation (not on every draft save) — drafts are
 * intentionally allowed to be incomplete so users can save progress
 * mid-build. The builder calls these from BOTH client (so the user
 * sees issues live) and server (so a broken POST/PUT can't slip in
 * via direct API call).
 *
 * Three rule categories:
 *   1. Trigger sanity — keyword flows need keywords, etc.
 *   2. Graph integrity — entry node exists, all next_node_key
 *      references resolve, no unreachable nodes, non-terminal nodes
 *      have an outgoing edge.
 *   3. Meta API limits — button title ≤20 chars, ≤3 buttons per
 *      send_buttons, ≤10 list rows total, ≤24 chars per list row
 *      title. Mirrors the runtime checks inside
 *      `src/lib/whatsapp/meta-api.ts` so save-time and send-time
 *      can never disagree.
 *
 * Issues carry enough field info that the builder can highlight the
 * exact input that triggered them. Node-scoped issues include
 * `node_key`; trigger-scoped use `scope: 'trigger'`.
 */

import { INTERACTIVE_LIMITS } from "@/lib/whatsapp/meta-api";
import { ANSWER_FORMATS, hasSingleNext } from "./types";
import { FORM_BUTTON_MAX } from "@/lib/forms/definition";
import { spreadsheetId } from "@/lib/google/spreadsheet-id";
import { catalogProblems } from "@/lib/whatsapp/catalog";
import { delayMs, MAX_DELAY_MS } from "./delay";
import { outgoingTargets } from "./edges";
import { PLACEHOLDER } from "./interpolate";
import { webhookBodyMode, webhookFields } from "./webhook-body";

export interface ValidationIssue {
  severity: "error" | "warning";
  scope: "flow" | "trigger" | "node";
  /** Stable node_key the issue is attached to, when scope === 'node'. */
  node_key?: string;
  /** Dotted path to the bad field, e.g. 'buttons.0.title'. */
  field?: string;
  message: string;
}

interface FlowInput {
  name: string;
  trigger_type: "keyword" | "first_inbound_message" | "manual";
  trigger_config: Record<string, unknown>;
  entry_node_id: string | null;
}

interface NodeInput {
  node_key: string;
  node_type: string;
  config: Record<string, unknown>;
}

export function validateFlowForActivation(
  flow: FlowInput,
  nodes: NodeInput[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // ---- name ----
  if (!flow.name || !flow.name.trim()) {
    issues.push({
      severity: "error",
      scope: "flow",
      field: "name",
      message: "Give the chatbot a name.",
    });
  }

  // ---- trigger ----
  issues.push(...validateTrigger(flow.trigger_type, flow.trigger_config));

  // ---- graph integrity ----
  if (!flow.entry_node_id) {
    issues.push({
      severity: "error",
      scope: "flow",
      field: "entry_node_id",
      message: "Add a Start step so the chatbot knows where to begin.",
    });
  }

  const keys = new Set(nodes.map((n) => n.node_key));
  if (nodes.length === 0) {
    issues.push({
      severity: "error",
      scope: "flow",
      message: "A chatbot needs at least one step.",
    });
  }

  if (flow.entry_node_id && !keys.has(flow.entry_node_id)) {
    issues.push({
      severity: "error",
      scope: "flow",
      field: "entry_node_id",
      message: `The first step ("${flow.entry_node_id}") no longer exists.`,
    });
  }

  // Duplicate node_key (the DB UNIQUE constraint catches this on save
  // too, but surfacing it client-side gives a friendlier error path).
  const seen = new Set<string>();
  for (const n of nodes) {
    if (seen.has(n.node_key)) {
      issues.push({
        severity: "error",
        scope: "node",
        node_key: n.node_key,
        message: `Duplicate node_key "${n.node_key}".`,
      });
    }
    seen.add(n.node_key);
  }

  // Per-node rules (Meta limits + dead-end + edge resolution).
  for (const n of nodes) {
    issues.push(...validateNode(n, keys));
  }

  // Reachability — every non-orphan node must be reachable from the
  // entry. Done after per-node validation so we don't double-report
  // when a node has bad config AND is unreachable.
  if (flow.entry_node_id && keys.has(flow.entry_node_id)) {
    const reached = reachableFromEntry(flow.entry_node_id, nodes);
    for (const n of nodes) {
      if (!reached.has(n.node_key)) {
        issues.push({
          severity: "warning",
          scope: "node",
          node_key: n.node_key,
          message: "This step isn't connected to the chatbot, so customers will never reach it.",
        });
      }
    }
  }

  for (const key of endlessLoop(nodes)) {
    issues.push({
      severity: "error",
      scope: "node",
      node_key: key,
      message:
        "These steps go round in a circle without ever waiting for the customer. Ask something in between, or connect this step elsewhere.",
    });
  }

  return issues;
}

/**
 * Steps on a circle the chatbot could never leave by itself. Steps that wait
 * for a reply break a circle, and so do steps with two outcomes (a check or a
 * webhook with a failure path), e.g. "wait an hour and look again".
 */
function endlessLoop(nodes: NodeInput[]): string[] {
  const next = new Map<string, string>();
  for (const n of nodes) {
    const cfg = n.config as { next_node_key?: string; error_next?: string };
    const oneWay =
      (hasSingleNext(n.node_type) && n.node_type !== "collect_input") ||
      ((n.node_type === "webhook" || n.node_type === "google_sheet") && !cfg.error_next);
    if (oneWay && cfg.next_node_key) next.set(n.node_key, cfg.next_node_key);
  }
  const looping: string[] = [];
  for (const start of next.keys()) {
    const seen = new Set<string>();
    let at: string | undefined = next.get(start);
    while (at && at !== start && !seen.has(at)) {
      seen.add(at);
      at = next.get(at);
    }
    if (at === start) looping.push(start);
  }
  return looping;
}

// ============================================================
// Trigger
// ============================================================

function validateTrigger(
  trigger_type: FlowInput["trigger_type"],
  trigger_config: Record<string, unknown>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (trigger_type === "keyword") {
    const keywords = Array.isArray(trigger_config.keywords)
      ? (trigger_config.keywords as unknown[])
      : null;
    if (!keywords || keywords.length === 0) {
      issues.push({
        severity: "error",
        scope: "trigger",
        field: "trigger_config.keywords",
        message: "Add at least one keyword that starts this chatbot.",
      });
    } else {
      // Empty / whitespace-only keywords are silent no-ops at match
      // time — call them out so the user doesn't think they configured
      // a keyword that never fires.
      const blanks = keywords.filter(
        (k) => typeof k !== "string" || !k.trim(),
      ).length;
      if (blanks > 0) {
        issues.push({
          severity: "warning",
          scope: "trigger",
          field: "trigger_config.keywords",
          message: `${blanks} keyword${blanks === 1 ? " is" : "s are"} blank — they won't match anything.`,
        });
      }
    }
  }
  // first_inbound_message / manual have no config; nothing to validate.

  return issues;
}

// ============================================================
// Per-node
// ============================================================

function validateNode(
  node: NodeInput,
  knownKeys: Set<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const cfg = node.config;
  const issue = (
    field: string,
    message: string,
    severity: ValidationIssue["severity"] = "error",
  ) =>
    issues.push({ severity, scope: "node", node_key: node.node_key, field, message });
  const filled = (key: string) =>
    typeof cfg[key] === "string" && (cfg[key] as string).trim() !== "";
  const checkNext = (key = "next_node_key", required = true) => {
    const target = cfg[key] as string | undefined;
    if (!target) {
      if (required) issue(key, "Choose what happens after this step.");
    } else if (!knownKeys.has(target)) {
      issue(key, `This leads to a step that no longer exists ("${target}").`);
    }
  };

  switch (node.node_type) {
    case "send_template": {
      if (!filled("template_name")) issue("template_name", "Choose a template.");
      const vars = (cfg.variables ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(vars)) {
        if (!String(v ?? "").trim()) {
          issue(`variables.${k}`, `Fill in {{${k}}} for this template.`);
        }
      }
      checkNext();
      break;
    }

    case "send_cta_url": {
      if (!filled("text")) issue("text", "Write the message shown above the button.");
      else if ((cfg.text as string).length > INTERACTIVE_LIMITS.bodyMaxLength) {
        issue("text", `The message is over ${INTERACTIVE_LIMITS.bodyMaxLength} characters (WhatsApp limit).`);
      }
      if (!filled("button_text")) issue("button_text", "Write the text on the button.");
      else if ((cfg.button_text as string).length > INTERACTIVE_LIMITS.buttonTitleMaxLength) {
        issue("button_text", `The button text is over ${INTERACTIVE_LIMITS.buttonTitleMaxLength} characters (WhatsApp limit).`);
      }
      if (typeof cfg.footer_text === "string" && cfg.footer_text.length > INTERACTIVE_LIMITS.footerMaxLength) {
        issue("footer_text", `The small text is over ${INTERACTIVE_LIMITS.footerMaxLength} characters (WhatsApp limit).`);
      }
      if (!isWebAddress(cfg.url)) {
        issue("url", "Enter a full web address that starts with https://");
      }
      checkNext();
      break;
    }

    case "send_form":
      if (!filled("form_id")) issue("form_id", "Choose a WhatsApp Flow.");
      if (!filled("text")) issue("text", "Write the message shown above the button.");
      else if ((cfg.text as string).length > INTERACTIVE_LIMITS.bodyMaxLength) {
        issue("text", `The message is over ${INTERACTIVE_LIMITS.bodyMaxLength} characters (WhatsApp limit).`);
      }
      if (!filled("button_text")) issue("button_text", "Write the text on the button.");
      else if ((cfg.button_text as string).length > FORM_BUTTON_MAX) {
        issue("button_text", `The button text is over ${FORM_BUTTON_MAX} characters (WhatsApp limit).`);
      }
      if (typeof cfg.footer_text === "string" && cfg.footer_text.length > INTERACTIVE_LIMITS.footerMaxLength) {
        issue("footer_text", `The small text is over ${INTERACTIVE_LIMITS.footerMaxLength} characters (WhatsApp limit).`);
      }
      checkNext();
      checkNext("default_next", false);
      break;

    case "send_catalog":
      for (const p of catalogProblems(cfg)) issue(p.field, p.message);
      checkNext();
      break;

    case "collect_utm":
      checkNext();
      break;

    case "google_sheet": {
      const op = cfg.operation as string;
      const pairs = (key: string) =>
        Array.isArray(cfg[key]) ? (cfg[key] as Record<string, string>[]) : [];
      if (!["append", "find", "update"].includes(op)) issue("operation", "Choose what to do in the sheet.");
      if (!spreadsheetId(String(cfg.spreadsheet ?? ""))) {
        issue("spreadsheet", "Paste the web address of the Google Sheet.");
      }
      if (op !== "append") {
        if (!filled("match_column")) issue("match_column", "Say which column to look in.");
        if (!filled("match_value")) issue("match_value", "Say which value to look for.");
      }
      if (op !== "find") {
        if (pairs("values").length === 0) issue("values", "Add at least one column to fill in.");
        pairs("values").forEach((v, i) => {
          if (!v.column?.trim()) issue(`values.${i}.column`, `Value ${i + 1} needs a column heading.`);
        });
      } else {
        if (pairs("save").length === 0) issue("save", "Add at least one column to keep.");
        pairs("save").forEach((v, i) => {
          if (!v.column?.trim()) issue(`save.${i}.column`, `Saved value ${i + 1} needs a column heading.`);
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(v.var_key ?? "")) {
            issue(`save.${i}.var_key`, `Saved value ${i + 1} needs a name made of letters, numbers and underscores.`);
          }
        });
      }
      checkNext();
      checkNext("error_next", false);
      break;
    }

    case "update_contact":
      if (!filled("field")) issue("field", "Choose which contact detail to update.");
      if (!filled("value")) issue("value", "Enter the new value.");
      checkNext();
      break;

    case "assign":
      if (!["team", "specific", "round_robin"].includes(cfg.mode as string)) {
        issue("mode", "Choose who gets the chat.");
      }
      if (cfg.mode === "team" && !cfg.team_id) issue("team_id", "Choose a team.");
      if (cfg.mode === "specific" && !cfg.agent_id) issue("agent_id", "Choose a teammate.");
      checkNext();
      break;

    case "chat_status":
      if (!["open", "pending", "closed"].includes(cfg.status as string)) {
        issue("status", "Choose the new chat status.");
      }
      checkNext();
      break;

    case "subscription":
      if (!["subscribe", "unsubscribe"].includes(cfg.mode as string)) {
        issue("mode", "Choose whether to subscribe or unsubscribe.");
      }
      checkNext();
      break;

    case "webhook": {
      if (!["GET", "POST"].includes(cfg.method as string)) {
        issue("method", "Choose GET or POST.");
      }
      if (!isWebAddress(cfg.url)) {
        issue("url", "Enter a full web address that starts with https://");
      }
      const mode = webhookBodyMode(cfg);
      const fields = webhookFields(cfg.fields);
      if (cfg.method === "GET" || mode === "fields") {
        if (cfg.method === "POST" && fields.length === 0) {
          issue("fields", "Add at least one value to send.");
        }
        const seen = new Set<string>();
        fields.forEach((f, i) => {
          const name = f.name.trim();
          if (!f.value.trim()) issue(`fields.${i}.value`, `Value ${i + 1} to send: choose what to send.`);
          if (!name) issue(`fields.${i}.name`, `Value ${i + 1} to send needs a name.`);
          else if (seen.has(name)) issue(`fields.${i}.name`, `Two values to send are both called "${name}".`);
          seen.add(name);
        });
      }
      if (cfg.method === "POST" && mode === "json" && !filled("body")) {
        issue("body", "Write the JSON to send, or choose another option.");
      }
      if (cfg.method === "POST" && mode === "json" && filled("body")) {
        try {
          JSON.parse((cfg.body as string).replace(PLACEHOLDER, "0"));
        } catch {
          issue("body", "The body isn't valid JSON.");
        }
      }
      const headers = Array.isArray(cfg.headers)
        ? (cfg.headers as Array<{ name?: string; value?: string }>)
        : [];
      headers.forEach((h, i) => {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(h.name?.trim() ?? "")) {
          issue(`headers.${i}.name`, `Header ${i + 1} needs a valid name.`);
        }
        if (!h.value?.trim()) {
          issue(`headers.${i}.value`, `Header ${i + 1} needs a value.`);
        }
      });
      const save = Array.isArray(cfg.save)
        ? (cfg.save as Array<{ path?: string; var_key?: string }>)
        : [];
      save.forEach((row, i) => {
        if (!row.path?.trim()) issue(`save.${i}.path`, `Saved value ${i + 1}: say which part of the response to keep.`);
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(row.var_key ?? "")) {
          issue(`save.${i}.var_key`, `Saved value ${i + 1} needs a name made of letters, numbers and underscores.`);
        }
      });
      checkNext();
      checkNext("error_next", false);
      break;
    }

    case "delay": {
      const ms = delayMs(cfg);
      if (ms === null) issue("amount", "Enter how long to wait.");
      else if (ms > MAX_DELAY_MS) issue("amount", "A delay can be at most 30 days.");
      else if (ms >= 24 * 60 * 60 * 1000) {
        issue(
          "amount",
          "WhatsApp only allows templates once 24 hours have passed since the customer's last message, so follow this with a template.",
          "warning",
        );
      }
      checkNext();
      break;
    }

    case "start_flow":
      if (!cfg.flow_id) issue("flow_id", "Choose the chatbot to start.");
      break;

    case "ai_handover":
      if (!filled("text")) issue("text", "Write the message that introduces the AI agent.");
      break;

    case "start": {
      const cfg = node.config as { next_node_key?: string };
      if (!cfg.next_node_key) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: "Choose what happens after Start.",
        });
      } else if (!knownKeys.has(cfg.next_node_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: `This leads to a step that no longer exists ("${cfg.next_node_key}").`,
        });
      }
      break;
    }

    case "send_message": {
      const cfg = node.config as { text?: string; next_node_key?: string };
      if (!cfg.text?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "text",
          message: "Write the message to send.",
        });
      }
      if (!cfg.next_node_key) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: "Choose what happens after this message.",
        });
      } else if (!knownKeys.has(cfg.next_node_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: `This leads to a step that no longer exists ("${cfg.next_node_key}").`,
        });
      }
      break;
    }

    case "send_media": {
      const cfg = node.config as {
        media_type?: "image" | "video" | "document";
        media_url?: string;
        caption?: string;
        next_node_key?: string;
      };
      if (
        !cfg.media_type ||
        !["image", "video", "document"].includes(cfg.media_type)
      ) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "media_type",
          message: "Choose a media type (image, video, or document).",
        });
      }
      if (!cfg.media_url?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "media_url",
          message: "Upload the file to send.",
        });
      }
      // Caption cap mirrors Meta's interactive body cap; documented as a
      // hard limit in the WhatsApp Cloud API media-message reference.
      if (cfg.caption && cfg.caption.length > INTERACTIVE_LIMITS.bodyMaxLength) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "caption",
          message: `Caption exceeds ${INTERACTIVE_LIMITS.bodyMaxLength} chars (WhatsApp limit).`,
        });
      }
      if (!cfg.next_node_key) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: "Choose what happens after this file is sent.",
        });
      } else if (!knownKeys.has(cfg.next_node_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: `This leads to a step that no longer exists ("${cfg.next_node_key}").`,
        });
      }
      break;
    }

    case "send_buttons": {
      const cfg = node.config as {
        text?: string;
        buttons?: Array<{
          reply_id?: string;
          title?: string;
          next_node_key?: string;
        }>;
      };
      if (!cfg.text?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "text",
          message: "Write the message shown above the buttons.",
        });
      }
      const btns = cfg.buttons ?? [];
      if (btns.length < 1) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "buttons",
          message: "Add at least one button.",
        });
      }
      if (btns.length > INTERACTIVE_LIMITS.maxButtons) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "buttons",
          message: `WhatsApp allows at most ${INTERACTIVE_LIMITS.maxButtons} buttons per message.`,
        });
      }
      const seenIds = new Set<string>();
      btns.forEach((b, i) => {
        const field = `buttons.${i}`;
        if (!b.reply_id?.trim()) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.reply_id`,
            message: `Button ${i + 1} needs a reply ID.`,
          });
        } else if (seenIds.has(b.reply_id)) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.reply_id`,
            message: `Duplicate button reply id "${b.reply_id}".`,
          });
        }
        if (b.reply_id) seenIds.add(b.reply_id);

        if (!b.title?.trim()) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.title`,
            message: `Button ${i + 1} needs a title.`,
          });
        } else if (b.title.length > INTERACTIVE_LIMITS.buttonTitleMaxLength) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.title`,
            message: `Button ${i + 1} title is over ${INTERACTIVE_LIMITS.buttonTitleMaxLength} chars (WhatsApp limit).`,
          });
        }

        if (!b.next_node_key) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.next_node_key`,
            message: `Choose what happens when button ${i + 1} is tapped.`,
          });
        } else if (!knownKeys.has(b.next_node_key)) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: `${field}.next_node_key`,
            message: `Button ${i + 1} leads to a step that no longer exists ("${b.next_node_key}").`,
          });
        }
      });
      checkNext("default_next", false);
      break;
    }

    case "send_list": {
      const cfg = node.config as {
        text?: string;
        button_label?: string;
        sections?: Array<{
          title?: string;
          rows?: Array<{
            reply_id?: string;
            title?: string;
            description?: string;
            next_node_key?: string;
          }>;
        }>;
      };
      if (!cfg.text?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "text",
          message: "Write the message shown above the list.",
        });
      }
      if (!cfg.button_label?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "button_label",
          message: "Write the text for the button that opens the list.",
        });
      }
      const sections = cfg.sections ?? [];
      const totalRows = sections.reduce(
        (sum, s) => sum + (s.rows?.length ?? 0),
        0,
      );
      if (totalRows < 1) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "sections",
          message: "Add at least one list option.",
        });
      }
      if (totalRows > INTERACTIVE_LIMITS.maxListRowsTotal) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "sections",
          message: `WhatsApp allows at most ${INTERACTIVE_LIMITS.maxListRowsTotal} list options in total.`,
        });
      }
      const seenIds = new Set<string>();
      sections.forEach((section, si) => {
        const rows = section.rows ?? [];
        rows.forEach((row, ri) => {
          const field = `sections.${si}.rows.${ri}`;
          if (!row.reply_id?.trim()) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.reply_id`,
              message: `Option ${ri + 1} in section ${si + 1} needs a reply ID.`,
            });
          } else if (seenIds.has(row.reply_id)) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.reply_id`,
              message: `Duplicate list row id "${row.reply_id}".`,
            });
          }
          if (row.reply_id) seenIds.add(row.reply_id);

          if (!row.title?.trim()) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.title`,
              message: `Option ${ri + 1} needs a title.`,
            });
          } else if (
            row.title.length > INTERACTIVE_LIMITS.listRowTitleMaxLength
          ) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.title`,
              message: `Option ${ri + 1} title exceeds ${INTERACTIVE_LIMITS.listRowTitleMaxLength} chars.`,
            });
          }
          if (
            row.description &&
            row.description.length >
              INTERACTIVE_LIMITS.listRowDescriptionMaxLength
          ) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.description`,
              message: `Option ${ri + 1} description exceeds ${INTERACTIVE_LIMITS.listRowDescriptionMaxLength} chars.`,
            });
          }
          if (!row.next_node_key) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.next_node_key`,
              message: `Choose what happens when option ${ri + 1} is tapped.`,
            });
          } else if (!knownKeys.has(row.next_node_key)) {
            issues.push({
              severity: "error",
              scope: "node",
              node_key: node.node_key,
              field: `${field}.next_node_key`,
              message: `Option ${ri + 1} leads to a step that no longer exists ("${row.next_node_key}").`,
            });
          }
        });
      });
      checkNext("default_next", false);
      break;
    }

    case "collect_input": {
      const cfg = node.config as {
        prompt_text?: string;
        var_key?: string;
        next_node_key?: string;
      };
      if (!cfg.prompt_text?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "prompt_text",
          message: "Write the question to ask the customer.",
        });
      }
      if (!cfg.var_key?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "var_key",
          message: "Name the answer so it can be saved.",
        });
      } else if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cfg.var_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "var_key",
          message: `Answer name "${cfg.var_key}" can only use letters, numbers and underscores, and can't start with a number.`,
        });
      }
      const format = node.config.validation;
      if (format !== undefined && !ANSWER_FORMATS.includes(format as "any")) {
        issue("validation", "Choose which kind of answer to accept.");
      }
      if (!cfg.next_node_key) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: "Choose what happens after the customer answers.",
        });
      } else if (!knownKeys.has(cfg.next_node_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: `This leads to a step that no longer exists ("${cfg.next_node_key}").`,
        });
      }
      break;
    }

    case "condition": {
      const cfg = node.config as {
        subject?: "var" | "tag" | "contact_field";
        subject_key?: string;
        operator?: "equals" | "contains" | "present" | "absent";
        value?: string;
        true_next?: string;
        false_next?: string;
      };
      if (!cfg.subject || !["var", "tag", "contact_field"].includes(cfg.subject)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "subject",
          message: "Choose what to check.",
        });
      }
      if (!cfg.subject_key?.trim()) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "subject_key",
          message: "Choose which answer, tag, or contact detail to check.",
        });
      }
      if (
        !cfg.operator ||
        !["equals", "contains", "present", "absent"].includes(cfg.operator)
      ) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "operator",
          message: "Choose how to compare it.",
        });
      } else if (
        (cfg.operator === "equals" || cfg.operator === "contains") &&
        (cfg.value === undefined || cfg.value === "")
      ) {
        issues.push({
          severity: "warning",
          scope: "node",
          node_key: node.node_key,
          field: "value",
          message: "No value to compare with — this will only match when the answer is empty.",
        });
      }
      for (const branch of ["true_next", "false_next"] as const) {
        const key = cfg[branch];
        if (!key) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: branch,
            message: `Choose what happens when the answer is ${branch === "true_next" ? "Yes" : "No"}.`,
          });
        } else if (!knownKeys.has(key)) {
          issues.push({
            severity: "error",
            scope: "node",
            node_key: node.node_key,
            field: branch,
            message: `The ${branch === "true_next" ? "Yes" : "No"} path leads to a step that no longer exists ("${key}").`,
          });
        }
      }
      break;
    }

    case "set_tag": {
      const cfg = node.config as {
        mode?: "add" | "remove";
        tag_id?: string;
        next_node_key?: string;
      };
      if (!cfg.mode || !["add", "remove"].includes(cfg.mode)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "mode",
          message: "Choose whether to add or remove the tag.",
        });
      }
      if (!cfg.tag_id) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "tag_id",
          message: "Choose a tag.",
        });
      }
      if (!cfg.next_node_key) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: "Choose what happens after tagging.",
        });
      } else if (!knownKeys.has(cfg.next_node_key)) {
        issues.push({
          severity: "error",
          scope: "node",
          node_key: node.node_key,
          field: "next_node_key",
          message: `This leads to a step that no longer exists ("${cfg.next_node_key}").`,
        });
      }
      break;
    }

    case "handoff":
    case "end":
      // Terminal nodes have no outgoing edges; nothing to validate
      // beyond their existence.
      break;

    default:
      issues.push({
        severity: "error",
        scope: "node",
        node_key: node.node_key,
        message: `Unknown node type "${node.node_type}".`,
      });
  }

  return issues;
}

/** http(s) address; placeholders are allowed anywhere after the scheme. */
function isWebAddress(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const url = value.trim().replace(PLACEHOLDER, "x");
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url).hostname.length > 0;
  } catch {
    return false;
  }
}

// ============================================================
// Reachability — BFS from the entry, follow outgoing edges per node
// ============================================================

export function reachableFromEntry(
  entryKey: string,
  nodes: NodeInput[],
): Set<string> {
  const byKey = new Map<string, NodeInput>();
  for (const n of nodes) byKey.set(n.node_key, n);

  const visited = new Set<string>();
  const queue: string[] = [entryKey];
  while (queue.length > 0) {
    const key = queue.shift() as string;
    if (visited.has(key)) continue;
    visited.add(key);
    const node = byKey.get(key);
    if (!node) continue;
    for (const next of outgoingTargets(node)) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return visited;
}
