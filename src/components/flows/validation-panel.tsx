"use client";

/**
 * Validation panel — surfaces every error and warning from
 * `validateFlowForActivation`. Lives once at the bottom of the
 * editor shell so it's visible in both views (canvas + list).
 *
 * Node-scoped issues are clickable: tapping one calls
 * `requestFlash(node_key)` on the editor context. List view's
 * useEffect on `flashKey` expands + scrolls + flashes the row;
 * canvas view's useEffect pans the viewport + flashes the card.
 * Both views read the same flashKey so the panel doesn't need
 * per-view plumbing.
 *
 * Trigger-scoped issues jump to the Start step, whose card shows the
 * trigger and whose side panel edits it.
 */

import { CircleAlert, CircleCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { ValidationIssue } from "@/lib/flows/validate";
import { useFlowEditor, useStepLabel } from "./flow-editor-state";

export function ValidationPanel() {
  const { state, issues, requestFlash } = useFlowEditor();
  const startKey = state.nodes.find((n) => n.node_type === "start")?.node_key;
  const t = useTranslations("Flows.validation");

  if (issues.length === 0) {
    // Opaque background + emerald accents so the panel stays readable when
    // sticky-positioned over scrolled-behind node cards (a translucent
    // bg-emerald-500/10 would bleed through ugly).
    return (
      <div className="flex items-center gap-2 rounded-lg border border-emerald-600/50 bg-background p-3 text-sm font-medium text-foreground">
        <CircleCheck className="h-4 w-4 shrink-0 text-emerald-500" />
        {t("noIssues")}
      </div>
    );
  }
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  return (
    <div
      className={cn(
        "rounded-lg border bg-background p-3",
        errors.length > 0 ? "border-red-500/40" : "border-amber-500/40",
      )}
    >
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        {errors.length > 0 ? (
          <CircleAlert className="h-4 w-4 text-red-400" />
        ) : (
          <CircleAlert className="h-4 w-4 text-amber-400" />
        )}
        {t("summary", { errorCount: errors.length, warningCount: warnings.length })}
      </div>
      <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
        {issues.map((i, ix) => (
          <IssueLine
            key={ix}
            issue={i}
            jumpKey={i.node_key ?? (i.scope === "trigger" ? startKey : undefined)}
            onJump={requestFlash}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Exported so the per-node card (list view) and the trigger panel
 * can render the same "icon + step name + message" formatting
 * for their own per-row issue lists without re-implementing the
 * tone / icon / accessibility logic.
 */
export function IssueLine({
  issue,
  jumpKey,
  onJump,
}: {
  issue: ValidationIssue;
  /** Step to take the user to when the line is clicked. */
  jumpKey?: string;
  onJump?: (key: string) => void;
}) {
  const t = useTranslations("Flows.validation");
  const { state } = useFlowEditor();
  const stepLabel = useStepLabel();
  const step = state.nodes.find((n) => n.node_key === issue.node_key);
  const stepTitle = step && stepLabel(step).title;
  const iconTone =
    issue.severity === "error" ? "text-red-400" : "text-amber-400";
  const body = (
    <>
      <CircleAlert className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", iconTone)} />
      <span className="min-w-0 flex-1">
        {stepTitle && (
          <span className="mr-1.5 font-semibold">{stepTitle}:</span>
        )}
        {issue.message}
      </span>
    </>
  );

  if (jumpKey && onJump) {
    return (
      <button
        type="button"
        onClick={() => onJump(jumpKey)}
        className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-[13px] text-foreground transition-colors hover:bg-muted/60"
        title={t("jumpToNode")}
      >
        {body}
      </button>
    );
  }
  return (
    <div className="flex items-start gap-2 rounded-md px-2 py-1 text-[13px] text-foreground">
      {body}
    </div>
  );
}
