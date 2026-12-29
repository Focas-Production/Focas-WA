/**
 * How a customer's reply is understood. Pure, so the runner and the editor's
 * test window decide exactly alike.
 */

import type {
  AnswerFormat,
  ConditionNodeConfig,
  SendButtonsNodeConfig,
  SendListNodeConfig,
} from "./types";

/**
 * Given a node + the customer's reply_id, return the next_node_key
 * to advance to, or `null` if no option matches.
 */
export function matchReplyId(
  node: { node_type: string; config: Record<string, unknown> },
  reply_id: string,
): string | null {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    const hit = cfg.buttons?.find((b) => b.reply_id === reply_id);
    return hit?.next_node_key ?? null;
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    for (const section of cfg.sections ?? []) {
      const hit = section.rows?.find((r) => r.reply_id === reply_id);
      if (hit) return hit.next_node_key;
    }
    return null;
  }
  return null;
}

/** The option whose visible text the customer typed instead of tapping. */
export function matchTypedOption(
  node: { node_type: string; config: Record<string, unknown> },
  text: string,
): string | null {
  const typed = text.trim().toLowerCase();
  if (!typed) return null;
  const options =
    node.node_type === "send_buttons"
      ? ((node.config as unknown as SendButtonsNodeConfig).buttons ?? [])
      : node.node_type === "send_list"
        ? ((node.config as unknown as SendListNodeConfig).sections ?? []).flatMap(
            (s) => s.rows ?? [],
          )
        : [];
  const hit = options.find((o) => o.title?.trim().toLowerCase() === typed);
  return hit?.next_node_key || null;
}

/** Whether a typed answer fits what the question asks for. */
export function isAcceptedAnswer(text: string, format?: AnswerFormat): boolean {
  const value = text.trim();
  if (!value) return false;
  switch (format) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
    case "phone": {
      const digits = value.replace(/[\s().-]/g, "");
      return /^\+?\d{7,15}$/.test(digits);
    }
    case "number":
      return /^[-+]?(\d+|\d{1,3}(,\d{2,3})+)(\.\d+)?$/.test(value);
    default:
      return true;
  }
}

/**
 * Evaluate a `condition` node's predicate against the current run
 * state. Exported pure for unit testing — the engine wraps it with a
 * DB lookup for `tag` / `contact_field` subjects.
 */
export function evaluateConditionPredicate(args: {
  operator: ConditionNodeConfig["operator"];
  /**
   * Resolved value of the subject. `undefined` means the subject is
   * absent (no var with that key / no such tag / contact field is
   * null). Pure function: caller does the DB lookup.
   */
  subjectValue: string | undefined;
  /** The configured comparison value, when applicable. */
  configValue: string | undefined;
}): boolean {
  switch (args.operator) {
    case "present":
      return args.subjectValue !== undefined && args.subjectValue !== "";
    case "absent":
      return args.subjectValue === undefined || args.subjectValue === "";
    case "equals":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue === (args.configValue ?? "");
    case "contains":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue.includes(args.configValue ?? "");
  }
}
