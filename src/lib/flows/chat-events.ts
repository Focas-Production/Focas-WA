/** "Chatbot started / finished" lines in a chat. Safe to import from the browser. */

/** How a chatbot was started. Stored with the run, names included, so the
 *  line stays right after a rule, key or colleague is renamed or deleted. */
export interface StartedBy {
  source: "keyword" | "first_message" | "rule" | "chatbot" | "inbox" | "api";
  id?: string;
  name?: string;
}
const SOURCES: ReadonlySet<string> = new Set<StartedBy["source"]>([
  "keyword", "first_message", "rule", "chatbot", "inbox", "api",
]);

export interface ChatRun {
  id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  flows: { name: string } | null;
  flow_run_events: { payload: { started_by?: { source?: unknown; name?: unknown } } | null }[];
}

export type ChatEventKind =
  | "started" | "finished" | "expired" | "handedOff" | "replaced" | "stoppedByAgent" | "stoppedByApi" | "failed";

export interface ChatEvent {
  id: string;
  created_at: string;
  kind: ChatEventKind;
  chatbot: string;
  startedBy: { source: StartedBy["source"]; name: string } | null;
}

function endKind(run: ChatRun): ChatEventKind {
  switch (run.status) {
    case "timed_out":
      return "expired";
    case "handed_off":
      return "handedOff";
    case "failed":
      return "failed";
    case "paused_by_agent":
      if (run.end_reason === "replaced_by_agent") return "replaced";
      return run.end_reason === "api_message" ? "stoppedByApi" : "stoppedByAgent";
    default:
      return "finished";
  }
}

/**
 * The start and end of each run, oldest first. `since` leaves out what
 * happened before the oldest message on screen.
 */
export function chatEvents(runs: ChatRun[], since: string | null = null): ChatEvent[] {
  const from = since ? Date.parse(since) : -Infinity;
  return runs
    .flatMap((run): ChatEvent[] => {
      const by = run.flow_run_events[0]?.payload?.started_by;
      const startedBy =
        typeof by?.source === "string" && SOURCES.has(by.source)
          ? { source: by.source as StartedBy["source"], name: typeof by.name === "string" ? by.name : "" }
          : null;
      const base = { chatbot: run.flows?.name ?? "", startedBy };
      return [
        { ...base, id: `${run.id}:start`, created_at: run.started_at, kind: "started" },
        ...(run.ended_at ? [{ ...base, id: `${run.id}:end`, created_at: run.ended_at, kind: endKind(run) }] : []),
      ];
    })
    .filter((e) => Date.parse(e.created_at) >= from)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

/** Puts events between messages by time. Messages keep their own order. */
export function mergeEvents<M extends { created_at: string }>(messages: M[], events: ChatEvent[]): (M | ChatEvent)[] {
  const out: (M | ChatEvent)[] = [];
  let next = 0;
  for (const m of messages) {
    while (next < events.length && Date.parse(events[next].created_at) < Date.parse(m.created_at)) out.push(events[next++]);
    out.push(m);
  }
  return [...out, ...events.slice(next)];
}

/** "04:38" until the reply window closes; "6d 04:38" for longer windows. */
export function formatTimeLeft(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  // The full 24 hours read as 24:00, not "1d 00:00".
  const inDays = days > 0 && minutes > 1440;
  const rest = inDays ? minutes - days * 1440 : minutes;
  const clock = [Math.floor(rest / 60), rest % 60].map((n) => String(n).padStart(2, "0")).join(":");
  return inDays ? `${days}d ${clock}` : clock;
}
