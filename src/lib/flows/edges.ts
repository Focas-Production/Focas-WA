/**
 * Derive canvas edges from the flow's node list.
 *
 * Edges live INSIDE each node's `config` JSONB (each button row /
 * list row / condition branch carries its own `next_node_key`). The
 * canvas needs them as a separate `{ source, target, label,
 * sourceHandle }` list to render arrows, and the labels need to be
 * meaningful — a `send_buttons` node with three buttons isn't useful
 * on the canvas if the three outgoing arrows are unlabeled.
 *
 * Why this lives in lib/flows (not next to flow-canvas.tsx): the
 * derivation is pure data manipulation with no React-Flow types in
 * it, which makes it (a) trivially unit-testable and (b) reusable by
 * the editable canvas (PR 2) without dragging in client-only deps.
 *
 * `sourceHandle` ids are stable strings the canvas wires up to its
 * per-node renderer's outgoing connection points. They match the
 * scheme PR 2's drag-to-connect handler will read:
 *   - `next`            for single-outgoing nodes
 *   - `button:<reply_id>` for send_buttons rows
 *   - `row:<reply_id>`    for send_list rows
 *   - `true` / `false`    for condition branches
 *   - `next` / `error`    for webhook and Google Sheets results
 *   - `default`           for any other reply to buttons / a list
 */

import type { BuilderNode } from "@/components/flows/shared";
import { hasSingleNext } from "./types";

export interface CanvasEdge {
  /** Stable per-edge id — required by React-Flow. */
  id: string;
  /** node_key of the source node. */
  source: string;
  /** node_key of the target node. */
  target: string;
  /** Identifies which outgoing slot on the source node this edge belongs to. */
  sourceHandle: string;
  /** Human-readable label rendered on the canvas (e.g. "Yes button"). */
  label?: string;
}

type Config = Record<string, unknown>;

/** The part of a node that decides where it can lead. */
type SlotNode = { node_type: string; config: Config };

/** Config key behind a fixed (non-list) outgoing slot of a node. */
function fixedSlots(nodeType: string): Array<{ id: string; key: string; label: string }> {
  if (hasSingleNext(nodeType)) {
    return [{ id: "next", key: "next_node_key", label: "Next" }];
  }
  switch (nodeType) {
    case "condition":
      return [
        { id: "true", key: "true_next", label: "true" },
        { id: "false", key: "false_next", label: "false" },
      ];
    case "send_form":
      return [
        { id: "next", key: "next_node_key", label: "Filled in" },
        { id: "default", key: "default_next", label: "Default" },
      ];
    case "webhook":
    case "google_sheet":
      return [
        { id: "next", key: "next_node_key", label: "Success" },
        { id: "error", key: "error_next", label: "Failed" },
      ];
    case "send_buttons":
    case "send_list":
      return [{ id: "default", key: "default_next", label: "Default" }];
    default:
      return [];
  }
}

function records(v: unknown): Config[] {
  return Array.isArray(v) ? (v as Config[]) : [];
}

/** The tappable options of a buttons / list node, in display order. */
function options(node: SlotNode): Array<{ id: string; option: Config }> {
  const prefix = node.node_type === "send_buttons" ? "button" : "row";
  const all =
    node.node_type === "send_buttons"
      ? records(node.config.buttons)
      : node.node_type === "send_list"
        ? records(node.config.sections).flatMap((s) => records(s.rows))
        : [];
  return all
    .filter((o) => typeof o.reply_id === "string" && o.reply_id)
    .map((option) => ({ id: `${prefix}:${option.reply_id}`, option }));
}

const optionLabel = (o: Config) =>
  typeof o.title === "string" ? o.title : (o.reply_id as string);

/** Patch every option of a buttons / list node; null when nothing changed. */
function mapOptions(
  node: BuilderNode,
  change: (option: Config) => Config,
): Config | null {
  let changed = false;
  const apply = (o: Config) => {
    const next = change(o);
    if (next !== o) changed = true;
    return next;
  };
  const patch =
    node.node_type === "send_buttons"
      ? { buttons: records(node.config.buttons).map(apply) }
      : {
          sections: records(node.config.sections).map((s) => ({
            ...s,
            rows: records(s.rows).map(apply),
          })),
        };
  return changed ? patch : null;
}

export function deriveCanvasEdges(nodes: BuilderNode[]): CanvasEdge[] {
  const knownKeys = new Set(nodes.map((n) => n.node_key));
  const edges: CanvasEdge[] = [];
  for (const node of nodes) {
    const add = (sourceHandle: string, target: unknown, label?: string) => {
      if (typeof target !== "string" || !target || !knownKeys.has(target)) return;
      edges.push({
        id: `${node.node_key}--${sourceHandle}--${target}`,
        source: node.node_key,
        target,
        sourceHandle,
        ...(label !== undefined && { label }),
      });
    };
    for (const { id, option } of options(node)) {
      add(id, option.next_node_key, optionLabel(option));
    }
    const single = hasSingleNext(node.node_type);
    for (const slot of fixedSlots(node.node_type)) {
      add(slot.id, node.config[slot.key], single ? undefined : slot.label);
    }
  }
  return edges;
}

// ============================================================
// Inverse operations — used by the canvas's drag-to-connect and
// delete-with-cleanup handlers (PR 2b). Kept in lib/flows so the
// canvas component stays free of edge-bookkeeping logic.
// ============================================================

/**
 * Outgoing-slot list for a node — used by the canvas to render one
 * source-side Handle per slot, labelled with the slot's user-facing
 * name. Order follows the order the slots appear in the node's
 * config so visual layout matches the form layout.
 *
 * Terminal nodes (handoff / end) return an empty list — they have
 * no outgoing edges and no source handles.
 */
export interface OutgoingSlot {
  /** Stable id matching the `sourceHandle` scheme used in
   *  CanvasEdge. */
  id: string;
  /** Visible label rendered next to the handle. */
  label: string;
}

export function outgoingSlots(node: BuilderNode): OutgoingSlot[] {
  return [
    ...options(node).map(({ id, option }) => ({
      id,
      label: optionLabel(option),
    })),
    ...fixedSlots(node.node_type).map(({ id, label }) => ({ id, label })),
  ];
}

/**
 * Compute the config patch to apply when the user drags an edge from
 * `sourceHandle` on a node to `targetKey`. Returns `null` when the
 * handle isn't recognised on the node type (defensive — React-Flow
 * would have to misroute for this to fire).
 *
 * For `send_buttons` and `send_list`, only the button/row with the
 * matching reply_id is patched; the rest of the array passes through
 * unchanged.
 */
export function applyEdgeConnection(
  node: BuilderNode,
  sourceHandle: string,
  targetKey: string,
): Record<string, unknown> | null {
  const slot = fixedSlots(node.node_type).find((f) => f.id === sourceHandle);
  if (slot) return { [slot.key]: targetKey };
  const hit = options(node).find((o) => o.id === sourceHandle);
  if (!hit) return null;
  return mapOptions(node, (o) =>
    o.reply_id === hit.option.reply_id ? { ...o, next_node_key: targetKey } : o,
  );
}

/**
 * Walk every node and clear any `next_node_key` / `true_next` /
 * `false_next` / `button.next_node_key` / `row.next_node_key`
 * reference to `deletedKey`. Cleared refs become the empty string —
 * the same "no target picked" sentinel the builder forms use.
 *
 * Returns a new array; original nodes are left untouched. Nodes
 * without any matching reference pass through by identity to avoid
 * needless re-renders downstream.
 */
export function unlinkNodeReferences(
  nodes: BuilderNode[],
  deletedKey: string,
): BuilderNode[] {
  return nodes.map((n) => {
    const patched = patchedConfigWithoutKey(n, deletedKey);
    return patched ? { ...n, config: patched } : n;
  });
}

/** Whether a step's ways out are choices, shown as one row each. */
export function isBranching(nodeType: string): boolean {
  return (
    nodeType === "send_buttons" ||
    nodeType === "send_list" ||
    (!hasSingleNext(nodeType) && fixedSlots(nodeType).length > 0)
  );
}

/** Every step a node can lead to, whether or not that step exists. */
export function outgoingTargets(node: SlotNode): string[] {
  return [
    ...options(node).map(({ option }) => option.next_node_key),
    ...fixedSlots(node.node_type).map(({ key }) => node.config[key]),
  ].filter((k): k is string => typeof k === "string" && k !== "");
}

function patchedConfigWithoutKey(
  node: BuilderNode,
  deletedKey: string,
): Record<string, unknown> | null {
  const cleared = fixedSlots(node.node_type)
    .filter((slot) => node.config[slot.key] === deletedKey)
    .map((slot) => [slot.key, ""]);
  const optionPatch = options(node).length
    ? mapOptions(node, (o) =>
        o.next_node_key === deletedKey ? { ...o, next_node_key: "" } : o,
      )
    : null;
  if (cleared.length === 0 && !optionPatch) return null;
  return { ...node.config, ...Object.fromEntries(cleared), ...optionPatch };
}
