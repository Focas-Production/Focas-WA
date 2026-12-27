/**
 * Helpers that turn the raw node graph into what a non-technical user
 * thinks in: an ordered, numbered list of steps with one clear start.
 *
 * Pure data functions — no React — so both editor views share them and
 * they stay trivially testable.
 */

import type { BuilderNode } from "@/components/flows/shared";
import { deriveCanvasEdges } from "./edges";

/** Horizontal distance between a step and the one added after it. */
const STEP_GAP_X = 380;
/** Box a card roughly occupies; used to avoid dropping steps on top of each other. */
const STEP_BOX = { width: 290, height: 180 };

/**
 * Which node the flow begins at. A flow with exactly one Start step has
 * only one sensible answer, so a missing / dangling entry resolves to it
 * instead of asking the user to "pick an entry node".
 */
export function resolveEntryNodeId(
  entryNodeId: string | null,
  nodes: BuilderNode[],
): string | null {
  if (entryNodeId && nodes.some((n) => n.node_key === entryNodeId)) {
    return entryNodeId;
  }
  const starts = nodes.filter((n) => n.node_type === "start");
  return starts.length === 1 ? starts[0].node_key : entryNodeId;
}

/**
 * Nodes in the order a customer meets them (breadth-first from the
 * entry), followed by any that aren't connected yet.
 */
export function orderSteps(
  nodes: BuilderNode[],
  entryNodeId: string | null,
): BuilderNode[] {
  const byKey = new Map(nodes.map((n) => [n.node_key, n]));
  const targets = new Map<string, string[]>();
  for (const e of deriveCanvasEdges(nodes)) {
    targets.set(e.source, [...(targets.get(e.source) ?? []), e.target]);
  }

  const seen = new Set<string>();
  const ordered: BuilderNode[] = [];
  const queue = entryNodeId ? [entryNodeId] : [];
  for (let i = 0; i < queue.length; i += 1) {
    const node = byKey.get(queue[i]);
    if (!node || seen.has(node.node_key)) continue;
    seen.add(node.node_key);
    ordered.push(node);
    queue.push(...(targets.get(node.node_key) ?? []));
  }
  return [...ordered, ...nodes.filter((n) => !seen.has(n.node_key))];
}

/** 1-based step number per node_key. Start steps aren't numbered. */
export function numberSteps(
  nodes: BuilderNode[],
  entryNodeId: string | null,
): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const n of orderSteps(nodes, entryNodeId)) {
    if (n.node_type !== "start") numbers.set(n.node_key, numbers.size + 1);
  }
  return numbers;
}

/** Free spot to the right of `source`, for a step added after it. */
export function positionAfter(
  source: BuilderNode,
  nodes: BuilderNode[],
  slotIndex = 0,
): { x: number; y: number } {
  const x = (source.position_x ?? 0) + STEP_GAP_X;
  let y = (source.position_y ?? 0) + slotIndex * STEP_BOX.height;
  const overlaps = () =>
    nodes.some(
      (n) =>
        Math.abs((n.position_x ?? 0) - x) < STEP_BOX.width &&
        Math.abs((n.position_y ?? 0) - y) < STEP_BOX.height,
    );
  while (overlaps()) y += 40;
  return { x, y };
}
