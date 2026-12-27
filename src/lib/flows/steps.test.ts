import { describe, expect, it } from "vitest";

import type { BuilderNode } from "@/components/flows/shared";
import {
  numberSteps,
  orderSteps,
  positionAfter,
  resolveEntryNodeId,
} from "./steps";

const node = (
  node_key: string,
  node_type: BuilderNode["node_type"],
  config: Record<string, unknown> = {},
  position?: [number, number],
): BuilderNode => ({
  node_key,
  node_type,
  config,
  position_x: position?.[0],
  position_y: position?.[1],
});

// Stored out of order on purpose.
const NODES = [
  node("orphan", "end"),
  node("b", "handoff"),
  node("a", "handoff"),
  node("menu", "send_buttons", {
    buttons: [
      { reply_id: "1", title: "A", next_node_key: "a" },
      { reply_id: "2", title: "B", next_node_key: "b" },
    ],
  }),
  node("start", "start", { next_node_key: "menu" }),
];

describe("resolveEntryNodeId", () => {
  it("keeps a valid entry", () => {
    expect(resolveEntryNodeId("menu", NODES)).toBe("menu");
  });
  it("falls back to the only start step when missing or dangling", () => {
    expect(resolveEntryNodeId(null, NODES)).toBe("start");
    expect(resolveEntryNodeId("gone", NODES)).toBe("start");
  });
  it("does not guess between several start steps", () => {
    expect(resolveEntryNodeId(null, [...NODES, node("s2", "start")])).toBeNull();
  });
});

describe("step order", () => {
  it("follows the conversation, unconnected steps last", () => {
    expect(orderSteps(NODES, "start").map((n) => n.node_key)).toEqual([
      "start",
      "menu",
      "a",
      "b",
      "orphan",
    ]);
  });
  it("numbers every step except start", () => {
    expect([...numberSteps(NODES, "start")]).toEqual([
      ["menu", 1],
      ["a", 2],
      ["b", 3],
      ["orphan", 4],
    ]);
  });
  it("terminates on loops", () => {
    const loop = [
      node("x", "send_message", { next_node_key: "y" }),
      node("y", "send_message", { next_node_key: "x" }),
    ];
    expect(orderSteps(loop, "x")).toHaveLength(2);
  });
});

describe("positionAfter", () => {
  it("places the step to the right without covering another", () => {
    const source = node("s", "start", {}, [0, 0]);
    const free = positionAfter(source, [source]);
    expect(free).toEqual({ x: 380, y: 0 });
    const taken = node("t", "end", {}, [380, 0]);
    expect(positionAfter(source, [source, taken]).y).toBeGreaterThanOrEqual(180);
  });
});
