"use client";

/**
 * Reusable field components shared across every per-node form.
 *
 * `NodeKeySelect` — picks a node from the flow's node list, rendered
 * by step number, name and content preview ("2. Send buttons — Hi…")
 * rather than its internal key.
 *
 * `NextNodeRow` — wraps NodeKeySelect with a label; the most common
 * per-node form row ("after this node, advance to…").
 *
 * `TextRow` — wraps Input or Textarea behind a label. Pure UI sugar
 * to keep per-node forms uncluttered.
 *
 * Lives in src/components/flows/forms/ so both the list view's
 * collapsed-card editor and the canvas view's side-panel editor
 * (introduced in this PR) mount the exact same form components.
 */

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useStepLabel } from "../flow-editor-state";
import { NodeIconChip, type BuilderNode } from "../shared";

export function TextRow({
  label,
  value,
  onChange,
  rows = 1,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
}) {
  return (
    <div>
      <label className="mb-1 block text-xs text-muted-foreground">{label}</label>
      {rows > 1 ? (
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={rows}
          className="bg-muted"
        />
      ) : (
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="bg-muted"
        />
      )}
    </div>
  );
}

export function NextNodeRow({
  value,
  allNodes,
  currentKey,
  onChange,
  label,
}: {
  value: string;
  allNodes: BuilderNode[];
  currentKey: string;
  onChange: (v: string) => void;
  label: string;
}) {
  const t = useTranslations("Flows.builder.form");
  return (
    <div>
      <label className="mb-1 block text-xs text-muted-foreground">{label}</label>
      <NodeKeySelect
        value={value || null}
        nodes={allNodes}
        excludeKey={currentKey}
        onChange={(v) => onChange(v ?? "")}
        placeholder={t("pickNextNode")}
      />
    </div>
  );
}

export function NodeKeySelect({
  value,
  nodes,
  excludeKey,
  onChange,
  placeholder,
  className,
}: {
  value: string | null;
  nodes: BuilderNode[];
  excludeKey?: string;
  onChange: (v: string | null) => void;
  placeholder?: string;
  className?: string;
}) {
  const t = useTranslations("Flows.builder.form");
  const stepLabel = useStepLabel();
  // Nothing can lead back into Start, so it's never a destination.
  const options = nodes.filter(
    (n) => n.node_key !== excludeKey && n.node_type !== "start",
  );
  const selected = nodes.find((n) => n.node_key === value);
  const renderStep = (n: BuilderNode) => {
    const { title, detail } = stepLabel(n);
    return (
      <span className="flex min-w-0 items-center gap-2">
        <NodeIconChip type={n.node_type} size={20} iconSize={12} />
        <span className="shrink-0">{title}</span>
        {detail && (
          <span className="max-w-48 truncate text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
    );
  };
  return (
    <Select
      value={value ?? "__none__"}
      onValueChange={(v) => onChange(v === "__none__" ? null : v)}
    >
      <SelectTrigger className={cn("w-full min-w-0 bg-muted", className)}>
        {/* Rendered explicitly: SelectValue would show the raw key. */}
        <SelectValue className="min-w-0 overflow-hidden">
          {selected ? (
            renderStep(selected)
          ) : (
            <span className="text-muted-foreground">{placeholder ?? "—"}</span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__none__">{t("none")}</SelectItem>
        {options.map((n) => (
          <SelectItem key={n.node_key} value={n.node_key}>
            {renderStep(n)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
