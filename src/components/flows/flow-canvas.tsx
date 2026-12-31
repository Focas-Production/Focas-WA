'use client';

/**
 * Diagram view of a flow, read left to right. Editable, in parity with
 * the list view. The trigger is shown on the Start card and edited in
 * its side panel.
 *
 * What this view does:
 *   - Renders every flow_node as a draggable tile, pan + zoom +
 *     minimap. Drag positions persist via the editor context
 *     (writing on dragStop, not every frame).
 *   - Renders each choice (button, list row, yes / no) as a row on
 *     the card, with an arrow leaving from that row.
 *   - Shows a "+" on every choice that leads nowhere yet; picking a
 *     step type there adds it, wires it, and opens it for editing.
 *   - Click a node → side-sheet opens with the same per-node form
 *     the list view uses, plus "Delete".
 *   - Drag from a source handle on one node to a target handle on
 *     another → wires that slot's `next_node_key`. Per-slot handles
 *     for multi-outgoing types (condition, send_buttons, send_list)
 *     so the user picks which branch they're wiring.
 *   - Backspace / Delete on a selected node → removes it AND clears
 *     every inbound `next_node_key` reference (no dangling arrows).
 *   - Delete on a selected edge → clears just that slot.
 *   - "+ Add node" floating button drops a new node at the visible
 *     viewport center.
 *   - Runs dagre auto-layout once on mount for flows whose
 *     `position_x` / `position_y` are all zero (pre-canvas flows
 *     and brand-new flows) — otherwise everything would pile at
 *     the origin.
 *
 * The toggle in `flow-editor-shell.tsx` swaps this in for
 * `<FlowBuilder>` on the same page. Both views share the same
 * `BuilderState` via `useFlowEditor()` — toggling never resets
 * unsaved edits, and a drag here updates the same nodes array the
 * list view reads.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Node as RfNode,
  type Edge as RfEdge,
  type NodeChange,
  type NodeProps,
  type OnNodeDrag,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { CircleAlert, Plus, Trash2, WandSparkles } from 'lucide-react';

import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  applyEdgeConnection,
  deriveCanvasEdges,
  isBranching,
  outgoingSlots,
} from '@/lib/flows/edges';
import {
  autoLayout,
  matchBranchOrder,
  shouldAutoLayout,
} from '@/lib/flows/layout';
import {
  NodeIconChip,
  nodeColors,
  summarizeNode,
  type BuilderNode,
  type NodeType,
} from './shared';
import { AddStepMenu } from './add-step-menu';
import { StepPerformance } from './performance';
import { useStepOptions } from './step-options';
import {
  applyNodePositions,
  useFlowEditor,
  useStepLabel,
  type BuilderState,
} from './flow-editor-state';
import { NodeConfigForm } from './forms/node-config-form';
import { TriggerPanel } from './trigger-panel';

// React-Flow node `data` payload — the bits our custom renderer needs.
interface NodeData extends Record<string, unknown> {
  node: BuilderNode;
  /** Validator's "look here" pulse — flashes the card border for
   *  ~1.6s. Drives a CSS animation, doesn't change layout. */
  isFlashed: boolean;
  /** Outgoing slot ids that already lead somewhere. */
  connectedSlots: Set<string>;
  onAddNext: (sourceKey: string, slotId: string, type: NodeType) => void;
}

const NODE_WIDTH = 270;
const FIT_VIEW = { padding: 0.15, maxZoom: 1 };
const LAYOUT = { direction: 'LR', rankSep: 110, nodeSep: 40 } as const;
/** Small flows fit on screen; the minimap only earns its space beyond this. */
const MINIMAP_MIN_NODES = 9;

/** Outgoing paths that aren't the customer's own options. */
const SLOT_LABELS: Record<string, string> = {
  true: 'branchYes',
  false: 'branchNo',
  next: 'branchSuccess',
  error: 'branchFailed',
  default: 'branchDefault',
};

/** Rough card height for the first layout, before cards are measured. */
function estimateHeight(node: BuilderNode): number {
  const rows = isBranching(node.node_type) ? outgoingSlots(node).length : 0;
  return 120 + rows * 38;
}

function layoutNodes(
  nodes: BuilderNode[],
  heights?: Map<string, number | undefined>
) {
  const boxes = nodes.map((n) => ({
    id: n.node_key,
    width: NODE_WIDTH,
    height: heights?.get(n.node_key) ?? estimateHeight(n),
  }));
  const edges = deriveCanvasEdges(nodes);
  return matchBranchOrder(autoLayout(boxes, edges, LAYOUT), boxes, edges);
}

// ============================================================
// Custom node — one card per step, written the way the customer
// experiences it: the message text, then the choices they can tap.
// ============================================================

// Green / red for a condition's yes / no paths; every other slot
// inherits the step's own hue. Derived from the start (emerald) and
// handoff (rose) colors so branch colors stay single-sourced in NODE_HUE.
function slotColor(nodeType: NodeType, slotId: string) {
  if (nodeType === 'condition') {
    return nodeColors(slotId === 'true' ? 'start' : 'handoff').solid;
  }
  if (slotId === 'error' || nodeType === 'webhook' || nodeType === 'google_sheet') {
    return nodeColors(slotId === 'next' ? 'start' : 'handoff').solid;
  }
  if (slotId === 'default') return nodeColors('end').solid;
  return nodeColors(nodeType).solid;
}

/** What the card says under its title; null when still to be filled in. */
function useCardText(node: BuilderNode, state: BuilderState): string | null {
  const t = useTranslations('Flows.builder');
  const tSummary = useTranslations('Flows.summary');
  const { names } = useStepOptions();
  const text = (key: string) => {
    const v = node.config[key];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  switch (node.node_type) {
    case 'start': {
      if (state.trigger_type === 'manual') return t('startsManually');
      if (state.trigger_type === 'first_inbound_message') {
        return t('startsOnFirstMessage');
      }
      const keywords = Array.isArray(state.trigger_config.keywords)
        ? (state.trigger_config.keywords as string[])
        : [];
      return keywords.length > 0
        ? t('startsOnKeyword', {
            keywords: keywords.map((k) => `“${k}”`).join(', '),
          })
        : t('startsNoKeyword');
    }
    case 'send_message':
    case 'send_buttons':
    case 'send_list':
      return text('text');
    case 'collect_input':
      return text('prompt_text');
    case 'handoff': {
      const note = text('note');
      return note ? t('agentNote', { note }) : t('nodes.handoff.blurb');
    }
    case 'end':
      return t('nodes.end.blurb');
    default:
      return summarizeNode(node, tSummary, names);
  }
}

function FlowNodeCard({ data, selected }: NodeProps) {
  const t = useTranslations('Flows.builder');
  const { state, issues } = useFlowEditor();
  const { node, isFlashed, connectedSlots, onAddNext } = data as NodeData;
  const c = nodeColors(node.node_type);
  const { title } = useStepLabel()(node);
  const text = useCardText(node, state);
  const slots = outgoingSlots(node);
  const branching = isBranching(node.node_type);
  // Start is entry-only; nothing leads into it, so no incoming handle.
  const hasTarget = node.node_type !== 'start';
  const hasError = issues.some(
    (i) =>
      i.severity === 'error' &&
      (i.node_key === node.node_key ||
        (node.node_type === 'start' && i.scope === 'trigger'))
  );

  const renderOutlet = (slotId: string, label: string) => {
    const color = slotColor(node.node_type, slotId);
    return (
      <>
        <Handle
          type="source"
          id={slotId}
          position={Position.Right}
          // Rows sit inside the card's padding; pull the dot out to its edge.
          style={{ borderColor: color, right: branching ? -14 : 0 }}
          className="!bg-card !h-3 !w-3 !border-2"
        />
        {!connectedSlots.has(slotId) && (
          // React events bubble through the menu's portal, so stop them
          // here or picking a step type would also "click" this card.
          <div
            className="nodrag nopan absolute top-1/2 z-10 -translate-y-1/2"
            style={{ right: branching ? -56 : -42 }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <AddStepMenu
              allowStart={false}
              side="right"
              onPick={(type) => onAddNext(node.node_key, slotId, type)}
              ariaLabel={t('addNextStepFor', { name: label })}
              className="border-primary bg-card text-primary hover:bg-primary hover:text-primary-foreground flex h-7 w-7 items-center justify-center rounded-full border border-dashed transition-colors"
            >
              <Plus className="h-4 w-4" />
            </AddStepMenu>
          </div>
        )}
      </>
    );
  };

  return (
    <div
      style={
        {
          '--nc': c.solid,
          '--nc-soft': c.soft,
          '--nc-ring': c.ring,
          '--nc-text': c.text,
          boxShadow: selected
            ? `0 0 0 1px ${c.solid}, 0 14px 36px -12px ${c.ring}`
            : undefined,
        } as React.CSSProperties
      }
      className={cn(
        'bg-card relative w-[270px] cursor-pointer rounded-xl border px-3.5 py-3 text-left shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-[box-shadow,border-color]',
        selected
          ? 'border-[var(--nc)]'
          : hasError
            ? 'border-destructive/60'
            : 'border-border hover:border-[var(--nc-ring)]',
        // Flash overrides hover/selected colors briefly. Tailwind's
        // built-in `animate-pulse` is too gentle; a ring with the
        // amber accent matches the list view's flash semantics.
        isFlashed && '!border-warning/40 ring-2 ring-warning/60'
      )}
    >
      {hasTarget && (
        <Handle
          type="target"
          position={Position.Left}
          className="!bg-card !h-3 !w-3 !border-2 !border-[var(--nc)]"
        />
      )}

      <div className="flex items-center gap-2.5">
        <NodeIconChip
          type={node.node_type}
          size={28}
          iconSize={16}
          className="rounded-md"
        />
        <span
          className="min-w-0 flex-1 truncate text-sm font-semibold"
          style={{ color: c.text }}
        >
          {title}
        </span>
        {hasError && (
          <span title={t('needsAttention')} className="shrink-0 text-destructive">
            <CircleAlert className="h-4 w-4" aria-label={t('needsAttention')} />
          </span>
        )}
      </div>
      <p
        className={cn(
          'mt-2 line-clamp-3 text-[13px] leading-relaxed break-words',
          text ? 'text-foreground' : 'text-muted-foreground italic'
        )}
      >
        {text ?? t('fillInStep')}
      </p>

      <StepPerformance nodeKey={node.node_key} />

      {branching && slots.length > 0 && (
        <div className="mt-3 flex flex-col gap-1.5">
          {slots.map((slot) => {
            const fixed =
              node.node_type === 'send_form' && slot.id === 'next'
                ? 'branchFilledIn'
                : SLOT_LABELS[slot.id];
            const label = fixed ? t(fixed) : slot.label;
            return (
              <div key={slot.id} className="relative">
                <div
                  className="bg-muted text-foreground truncate rounded-lg border px-3 py-1.5 text-center text-[13px] font-medium"
                  style={{ borderColor: slotColor(node.node_type, slot.id) }}
                  title={label}
                >
                  {label}
                </div>
                {renderOutlet(slot.id, label)}
              </div>
            );
          })}
        </div>
      )}

      {!branching && slots.length === 1 && renderOutlet(slots[0].id, title)}
    </div>
  );
}

const NODE_TYPES = { flow: FlowNodeCard };

// ============================================================
// Root canvas
// ============================================================

/**
 * Outer wrapper provides the React-Flow context to the inner body,
 * so `useReactFlow()` works from anywhere in `FlowCanvasInner`
 * (notably, the pan-to-flash effect). The split is required because
 * useReactFlow() must be called inside a ReactFlowProvider.
 */
export function FlowCanvas() {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner />
    </ReactFlowProvider>
  );
}

function FlowCanvasInner() {
  const t = useTranslations('Flows.builder');
  const {
    state,
    setState,
    addNodeAfter,
    updateNodeConfig,
    updateNodePosition,
    updateNodePositions,
    removeNode,
    flashKey,
  } = useFlowEditor();
  const reactFlow = useReactFlow();
  const builderNodes = state.nodes;
  const entryNodeId = state.entry_node_id;

  // Side-panel state — which node's form is open. Canvas-only UI; the
  // list view's analogue is the per-card expanded set in
  // flow-builder.tsx.
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const selectedNode = useMemo(
    () =>
      selectedNodeKey
        ? (builderNodes.find((n) => n.node_key === selectedNodeKey) ?? null)
        : null,
    [selectedNodeKey, builderNodes]
  );

  const autoLayoutPositions = useMemo(
    () => (shouldAutoLayout(builderNodes) ? layoutNodes(builderNodes) : null),
    [builderNodes]
  );

  // Add a step after an open branch and go straight to filling it in.
  const handleAddNext = useCallback(
    (sourceKey: string, slotId: string, type: NodeType) => {
      setSelectedNodeKey(addNodeAfter(sourceKey, slotId, type));
    },
    [addNodeAfter]
  );

  // If dagre had to place an all-zero flow, persist the generated
  // positions into editor state once. Otherwise the next drag would
  // save only the dragged node and every other node would fall back
  // to (0,0), which feels like nodes teleporting around the canvas.
  const persistedAutoLayoutRef = useRef(false);
  useEffect(() => {
    if (!autoLayoutPositions || persistedAutoLayoutRef.current) return;
    persistedAutoLayoutRef.current = true;
    updateNodePositions(
      Object.fromEntries(
        [...autoLayoutPositions].map(([key, pos]) => [key, pos])
      )
    );
  }, [autoLayoutPositions, updateNodePositions]);

  const derivedRfNodes = useMemo(() => {
    const connected = new Map<string, Set<string>>();
    for (const e of deriveCanvasEdges(builderNodes)) {
      const slots = connected.get(e.source) ?? new Set<string>();
      connected.set(e.source, slots.add(e.sourceHandle));
    }
    const nodes: RfNode<NodeData>[] = builderNodes.map((n) => {
      const fallback = autoLayoutPositions?.get(n.node_key);
      return {
        id: n.node_key,
        type: 'flow',
        position: {
          x: fallback?.x ?? n.position_x ?? 0,
          y: fallback?.y ?? n.position_y ?? 0,
        },
        data: {
          node: n,
          isFlashed: n.node_key === flashKey,
          connectedSlots: connected.get(n.node_key) ?? new Set<string>(),
          onAddNext: handleAddNext,
        },
        // The flow always begins at Start, so a stray Backspace can't
        // remove it and leave the flow without a beginning.
        deletable: !(n.node_type === 'start' && n.node_key === entryNodeId),
      };
    });

    return nodes;
  }, [builderNodes, entryNodeId, flashKey, autoLayoutPositions, handleAddNext]);

  const [rfNodes, setRfNodes] = useState<RfNode<NodeData>[]>(derivedRfNodes);

  // Sync during render (not in an effect) when the flow changes. Keeps
  // React-Flow's measured size / selection so cards don't blink while
  // the user types in the side panel.
  const [syncedFrom, setSyncedFrom] = useState(derivedRfNodes);
  if (syncedFrom !== derivedRfNodes) {
    setSyncedFrom(derivedRfNodes);
    const old = new Map(rfNodes.map((n) => [n.id, n]));
    setRfNodes(
      derivedRfNodes.map((n) => ({
        ...n,
        measured: old.get(n.id)?.measured,
        selected: old.get(n.id)?.selected,
      }))
    );
  }

  const rfEdges = useMemo(() => {
    const canvasEdges = deriveCanvasEdges(builderNodes);

    // sourceHandle is now wired up — the FlowNodeCard renders a Handle
    // per slot whose id matches the scheme in edges.ts, so React-Flow
    // can hang the arrow off the right place on each card.
    // No edge labels: each arrow leaves from the button / answer it
    // belongs to, so repeating the text on the line is just noise.
    const types = new Map(builderNodes.map((n) => [n.node_key, n.node_type]));
    const rfEdges: RfEdge[] = canvasEdges.map((e) => {
      const color = slotColor(types.get(e.source)!, e.sourceHandle);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        style: { stroke: color, strokeWidth: 2 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color,
          width: 18,
          height: 18,
        },
      };
    });

    return rfEdges;
  }, [builderNodes]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<RfNode<NodeData>>[]) => {
      setRfNodes((nodes) => applyNodeChanges(changes, nodes));
    },
    []
  );

  // Drag-to-position: React-Flow tracks the visual drag internally and
  // fires this once on release. We write the final coordinate back to
  // the editor context (which flips `dirty`); save then ships the new
  // positions in the existing PUT /api/flows/[id] body (the route
  // already destructures position_x / position_y per migration 010).
  // Writing only on dragStop (not on every position-change tick during
  // the drag) keeps state updates cheap on long drags.
  const handleNodeDragStop = useCallback<OnNodeDrag<RfNode<NodeData>>>(
    (_event, node) => {
      updateNodePosition(node.id, node.position.x, node.position.y);
    },
    [updateNodePosition]
  );

  // "Tidy up" — redo the left-to-right layout using real card sizes.
  const handleTidy = useCallback(() => {
    const heights = new Map(
      reactFlow.getNodes().map((n) => [n.id, n.measured?.height])
    );
    setState((s) => ({
      ...s,
      nodes: applyNodePositions(
        s.nodes,
        Object.fromEntries(layoutNodes(s.nodes, heights))
      ),
    }));
    // Wait for the new positions to render before framing them.
    window.setTimeout(
      () => void reactFlow.fitView({ ...FIT_VIEW, duration: 300 }),
      60
    );
  }, [reactFlow, setState]);

  // Pan to the flashed node when the validator panel requests one.
  // Animate over 400ms; landing zoom is whatever the user already has
  // (don't force a zoom reset — that would be jarring mid-edit).
  useEffect(() => {
    if (!flashKey) return;
    const node = builderNodes.find((n) => n.node_key === flashKey);
    if (!node) return;
    const x = (node.position_x ?? 0) + NODE_WIDTH / 2;
    const y = (node.position_y ?? 0) + estimateHeight(node) / 2;
    reactFlow.setCenter(x, y, {
      zoom: reactFlow.getZoom(),
      duration: 400,
    });
  }, [flashKey, builderNodes, reactFlow]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: RfNode<NodeData>) => {
      setSelectedNodeKey(node.id);
    },
    []
  );

  // Drag-to-connect: React-Flow fires onConnect when the user drops a
  // handle drag onto a target handle. We look up the source node,
  // compute the right config patch via applyEdgeConnection (matches
  // the same slot scheme as deriveCanvasEdges), and dispatch via
  // updateNodeConfig. The resulting state change re-derives edges on
  // the next render — no need to maintain a separate edge list.
  const handleConnect = useCallback(
    (connection: Connection) => {
      if (
        !connection.source ||
        !connection.target ||
        !connection.sourceHandle
      ) {
        return;
      }
      const sourceNode = builderNodes.find(
        (n) => n.node_key === connection.source
      );
      if (!sourceNode) return;
      // Self-loops are a footgun (a button whose target is its own
      // node = infinite reprompt). Reject silently — the user can
      // still wire one via the per-node dropdown if they really want.
      if (connection.source === connection.target) return;
      const patch = applyEdgeConnection(
        sourceNode,
        connection.sourceHandle,
        connection.target
      );
      if (patch) updateNodeConfig(connection.source, patch);
    },
    [builderNodes, updateNodeConfig]
  );

  // Keyboard delete (Backspace / Delete) + drag-to-trash. React-Flow
  // fires this with the set of deleted-node objects; we route each
  // through the editor context's removeNode (which now also unlinks
  // inbound references so no dangling arrows survive). Closing the
  // side panel on delete keeps the UI honest if the user deleted the
  // node currently being edited.
  const handleNodesDelete = useCallback(
    (deleted: RfNode<NodeData>[]) => {
      for (const n of deleted) {
        removeNode(n.id);
        if (selectedNodeKey === n.id) setSelectedNodeKey(null);
      }
    },
    [removeNode, selectedNodeKey]
  );

  // Edge delete: clear the source node's slot rather than removing
  // anything. Edges are derived from configs, so the only way to
  // "delete" one is to null out its underlying next_node_key.
  const handleEdgesDelete = useCallback(
    (deleted: RfEdge[]) => {
      for (const e of deleted) {
        if (!e.sourceHandle) continue;
        const sourceNode = builderNodes.find((n) => n.node_key === e.source);
        if (!sourceNode) continue;
        const patch = applyEdgeConnection(sourceNode, e.sourceHandle, '');
        if (patch) updateNodeConfig(e.source, patch);
      }
    },
    [builderNodes, updateNodeConfig]
  );

  // Wrapped mutators that target the currently-selected node — pass to
  // the form so each keystroke goes through the editor context (which
  // flips `dirty` and feeds the validator).
  const onSelectedUpdateConfig = useCallback(
    (patch: Record<string, unknown>) => {
      if (selectedNodeKey) updateNodeConfig(selectedNodeKey, patch);
    },
    [selectedNodeKey, updateNodeConfig]
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selectedNodeKey) return;
    removeNode(selectedNodeKey);
    setSelectedNodeKey(null);
  }, [selectedNodeKey, removeNode]);

  const handleSetEntry = useCallback(() => {
    if (!selectedNodeKey) return;
    setState((s) => ({ ...s, entry_node_id: selectedNodeKey }));
  }, [selectedNodeKey, setState]);

  if (rfNodes.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-3 text-sm">
        <p>{t('noNodesYet')}</p>
        <CanvasAddNodeButton onAdded={setSelectedNodeKey} />
      </div>
    );
  }

  return (
    <>
      <div className="h-full w-full overflow-hidden">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={FIT_VIEW}
          proOptions={{ hideAttribution: true }}
          onNodesChange={handleNodesChange}
          onNodeDragStop={handleNodeDragStop}
          onNodeClick={handleNodeClick}
          onConnect={handleConnect}
          onNodesDelete={handleNodesDelete}
          onEdgesDelete={handleEdgesDelete}
          // Default is "Backspace" only — accept both so Mac users
          // hitting Delete (Fn+Backspace) get the same behavior.
          deleteKeyCode={['Backspace', 'Delete']}
          nodesConnectable={true}
          edgesFocusable={true}
          elementsSelectable={true}
          // Lower default min/max zoom than the lib's defaults; the
          // tiles already truncate their summary at a reasonable
          // size, so we don't need to zoom past 1.5x.
          minZoom={0.2}
          maxZoom={1.5}
        >
          {/* Dot grid, matching the design's faint canvas backdrop. */}
          <Background
            variant={BackgroundVariant.Dots}
            gap={22}
            size={1.4}
            color="var(--border)"
          />
          <Controls
            className="!border-border !bg-card [&_button]:!border-border [&_button]:!bg-card [&_button:hover]:!bg-muted [&_button_svg]:!fill-foreground !overflow-hidden !rounded-xl !border !shadow-[0_6px_20px_-8px_rgba(0,0,0,0.5)]"
            showInteractive={false}
          />
          {builderNodes.length >= MINIMAP_MIN_NODES && (
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) =>
                nodeColors((n.data as NodeData).node.node_type).solid
              }
              nodeStrokeWidth={0}
              nodeBorderRadius={3}
              maskColor="color-mix(in oklch, var(--background) 70%, transparent)"
              className="!border-border !bg-card !rounded-xl !border !shadow-[0_6px_20px_-8px_rgba(0,0,0,0.5)]"
            />
          )}
          <Panel position="top-left" className="!top-4 !left-4 flex gap-2">
            <CanvasAddNodeButton onAdded={setSelectedNodeKey} />
            <button
              type="button"
              onClick={handleTidy}
              className="border-border bg-card text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors"
            >
              <WandSparkles className="h-4 w-4" />
              {t('tidyUp')}
            </button>
          </Panel>
        </ReactFlow>
      </div>

      <NodeEditSheet
        node={selectedNode}
        isEntry={selectedNode?.node_key === entryNodeId}
        canSetEntry={
          builderNodes.find((n) => n.node_key === entryNodeId)?.node_type !==
          'start'
        }
        allNodes={builderNodes}
        onClose={() => setSelectedNodeKey(null)}
        onUpdateConfig={onSelectedUpdateConfig}
        onDelete={handleDeleteSelected}
        onSetEntry={handleSetEntry}
        t={t}
      />
    </>
  );
}

// ============================================================
// Side panel — opens when a canvas node is clicked. Mounts the
// shared NodeConfigForm dispatcher so edits made here behave
// identically to the list view's per-card editor.
// ============================================================

function NodeEditSheet({
  node,
  isEntry,
  canSetEntry,
  allNodes,
  onClose,
  onUpdateConfig,
  onDelete,
  onSetEntry,
  t,
}: {
  node: BuilderNode | null;
  isEntry: boolean;
  /** Only older flows that don't begin at a Start step need this. */
  canSetEntry: boolean;
  allNodes: BuilderNode[];
  onClose: () => void;
  onUpdateConfig: (patch: Record<string, unknown>) => void;
  onDelete: () => void;
  onSetEntry: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  // Sheet is controlled — opens when a node is selected, closes via
  // Esc / overlay / close button (all delegated to onClose).
  const open = node !== null;
  const stepLabel = useStepLabel();
  if (!node) {
    return (
      <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
        <SheetContent side="right" className="w-full sm:max-w-md" />
      </Sheet>
    );
  }
  const c = nodeColors(node.node_type);
  const isStart = isEntry && node.node_type === 'start';
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent
        side="right"
        className="border-border bg-popover flex w-full flex-col gap-0 border-l p-0 sm:max-w-md"
      >
        <SheetHeader className="border-border flex-row items-center gap-3 space-y-0 border-b px-5 py-4">
          <NodeIconChip type={node.node_type} size={36} iconSize={18} />
          <div className="min-w-0 flex-1">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold">
              <span style={{ color: c.text }}>{stepLabel(node).title}</span>
              {isEntry && !isStart && (
                <span className="rounded bg-success/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-success uppercase">
                  {t('badgeEntry')}
                </span>
              )}
            </SheetTitle>
            <SheetDescription className="text-muted-foreground mt-0.5 text-xs">
              {t(`nodes.${node.node_type}.blurb`)}
            </SheetDescription>
          </div>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {isStart && <TriggerPanel />}
          <NodeConfigForm
            node={node}
            allNodes={allNodes}
            showAdvanced={false}
            onUpdateConfig={onUpdateConfig}
          />
        </div>

        <SheetFooter className="border-border border-t px-5 py-3 sm:flex-row sm:justify-between">
          {!isEntry && canSetEntry ? (
            <Button variant="ghost" size="sm" onClick={onSetEntry}>
              {t('setAsEntry')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {!isStart && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onDelete}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive/80"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('deleteNode')}
              </Button>
            )}
            <Button size="sm" onClick={onClose}>
              {t('done')}
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ============================================================
// Toolbar add button — drops an unconnected step in the middle of the
// visible area. The "+" on each open branch is the usual way to add one.
// ============================================================

function CanvasAddNodeButton({ onAdded }: { onAdded: (key: string) => void }) {
  const t = useTranslations('Flows.builder');
  const reactFlow = useReactFlow();
  const { addNode } = useFlowEditor();

  const handleAdd = (type: NodeType) => {
    const rect = document.querySelector('.react-flow')?.getBoundingClientRect();
    const center =
      rect &&
      reactFlow.screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
    onAdded(
      addNode(
        type,
        center && { x: center.x - NODE_WIDTH / 2, y: center.y - 60 }
      )
    );
  };

  return (
    <AddStepMenu
      onPick={handleAdd}
      ariaLabel={t('addNode')}
      className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-colors"
    >
      <Plus className="h-4 w-4" />
      {t('addNode')}
    </AddStepMenu>
  );
}
