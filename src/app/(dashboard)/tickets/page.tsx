"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import {
  AlertTriangle,
  BellRing,
  Loader2,
  MessageSquare,
  Settings2,
  StickyNote,
  Ticket as TicketIcon,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePagedList } from "@/hooks/use-pagination";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { TriageSettingsDialog } from "@/components/tickets/triage-settings-dialog";
import { TicketNotes, type TicketNoteView } from "@/components/tickets/ticket-notes";

type Priority = "high" | "normal" | "low";
type Status = "open" | "in_progress" | "resolved";

interface Ticket {
  id: string;
  conversation_id: string;
  contact_id: string | null;
  priority: Priority;
  status: Status;
  category: string | null;
  summary: string | null;
  reason: string | null;
  last_message_text: string | null;
  message_count: number;
  alert_sent_at: string | null;
  alert_error: string | null;
  last_message_at: string;
  created_at: string;
  contacts: { name: string | null; phone: string | null } | null;
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

const PRIORITY_STYLE: Record<Priority, string> = {
  high: "border-red-500/40 bg-red-500/10 text-red-500",
  normal: "border-amber-500/40 bg-amber-500/10 text-amber-500",
  low: "border-border bg-muted text-muted-foreground",
};

/** DB stores 'normal'; the team calls it Medium. */
const PRIORITY_LABEL: Record<Priority, string> = {
  high: "High",
  normal: "Medium",
  low: "Low",
};

const STATUS_LABEL: Record<Status, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
};

type StatusFilter = "active" | "resolved" | "all";

const SELECT_CLASS =
  "h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground [&>option]:bg-popover [&>option]:text-popover-foreground focus:outline-none focus:ring-2 focus:ring-ring";

export default function TicketsPage() {
  const router = useRouter();
  const { accountId, user, canEditSettings, canManageMembers, canSendMessages } = useAuth();
  const [notesByTicket, setNotesByTicket] = useState<Record<string, TicketNoteView[]>>({});
  const [openNotes, setOpenNotes] = useState<Set<string>>(new Set());
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [priorityFilter, setPriorityFilter] = useState<Priority | "all">("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Triage on/off + setup state shown in the header.
  const [triage, setTriage] = useState<{
    enabled: boolean;
    alertEnabled: boolean;
    hasAlert: boolean;
  } | null>(null);
  const [hasAiKey, setHasAiKey] = useState<boolean | null>(null);
  const [toggling, setToggling] = useState<null | "enabled" | "alert_enabled">(null);

  const loadTriage = useCallback(async () => {
    if (!accountId) return;
    const { data } = await createClient()
      .from("triage_settings")
      .select("*")
      .eq("account_id", accountId)
      .maybeSingle();
    setTriage({
      enabled: !!data?.enabled,
      // Missing column (migration 056 not applied) reads as ON.
      alertEnabled: data?.alert_enabled !== false,
      hasAlert: !!(data?.alert_phone && data?.alert_template_name),
    });
  }, [accountId]);

  useEffect(() => {
     
    loadTriage();
    fetch("/api/ai/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => setHasAiKey(!!b?.has_key))
      .catch(() => setHasAiKey(null));
  }, [loadTriage]);

  const toggleSetting = useCallback(
    async (column: "enabled" | "alert_enabled", next: boolean) => {
      if (!accountId) return;
      setToggling(column);
      setTriage((prev) =>
        prev
          ? { ...prev, [column === "enabled" ? "enabled" : "alertEnabled"]: next }
          : prev,
      );
      const { error: upErr } = await createClient()
        .from("triage_settings")
        .upsert({ account_id: accountId, [column]: next });
      setToggling(null);
      const what = column === "enabled" ? "Ticket system" : "WhatsApp alert";
      if (upErr) {
        toast.error(
          upErr.message.includes("alert_enabled")
            ? "Run supabase/migrations/056_triage_alert_switch.sql first."
            : `Failed to update: ${upErr.message}`,
        );
      } else {
        toast.success(`${what} turned ${next ? "ON" : "OFF"}`);
      }
      loadTriage();
    },
    [accountId, loadTriage],
  );

  const load = useCallback(async () => {
    if (!accountId) return;
    let q = createClient()
      .from("tickets")
      .select("*, contacts(name, phone)")
      .eq("account_id", accountId)
      .order("last_message_at", { ascending: false })
      .limit(500);
    if (statusFilter === "active") q = q.neq("status", "resolved");
    if (statusFilter === "resolved") q = q.eq("status", "resolved");
    const { data, error: fetchErr } = await q;
    if (fetchErr) {
      setError(fetchErr.message);
      return;
    }
    setError(null);
    const rows = (data ?? []) as Ticket[];
    setTickets(rows);

    // Notes in a separate query so a missing notes table (migration 057
    // not applied yet) never breaks the ticket list.
    const ids = rows.map((r) => r.id);
    if (ids.length === 0) {
      setNotesByTicket({});
      return;
    }
    // Batched — hundreds of uuids in one GET URL can exceed proxy limits.
    const supabase = createClient();
    const notes: TicketNoteView[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const { data: batch, error: notesErr } = await supabase
        .from("ticket_notes")
        .select("id, ticket_id, body, author_id, author_name, source, created_at")
        .in("ticket_id", ids.slice(i, i + 100))
        .order("created_at", { ascending: true });
      if (notesErr) break; // e.g. migration 057 not applied — show tickets without notes
      notes.push(...((batch ?? []) as TicketNoteView[]));
    }
    const grouped: Record<string, TicketNoteView[]> = {};
    for (const n of notes) {
      (grouped[n.ticket_id] ??= []).push(n);
    }
    setNotesByTicket(grouped);
  }, [accountId, statusFilter]);

  const toggleNotes = useCallback((id: string) => {
    setOpenNotes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
     
    load();
  }, [load]);

  // Realtime: reload on any ticket change (new message, escalation,
  // a teammate resolving). Reload rather than patch so the contact
  // join stays filled in.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("tickets-page")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tickets" },
        () => load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [load]);

  const counts = useMemo(() => {
    const c = { all: 0, high: 0, normal: 0, low: 0 };
    for (const t of tickets ?? []) {
      c.all += 1;
      c[t.priority] += 1;
    }
    return c;
  }, [tickets]);

  const visible = useMemo(
    () =>
      (tickets ?? [])
        .filter((t) => priorityFilter === "all" || t.priority === priorityFilter)
        .sort(
          (a, b) =>
            PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
            b.last_message_at.localeCompare(a.last_message_at),
        ),
    [tickets, priorityFilter],
  );
  const { shown, pager } = usePagedList("tickets", visible, [
    statusFilter,
    priorityFilter,
  ]);

  const updateTicket = useCallback(
    async (id: string, patch: Partial<Pick<Ticket, "status" | "priority">>) => {
      setTickets((prev) =>
        prev?.map((t) => (t.id === id ? { ...t, ...patch } : t)) ?? prev,
      );
      // Through the server so the change also fires the ticket.updated
      // webhook (keeps the LMS admin in sync).
      const res = await fetch(`/api/tickets/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.error ?? "Failed to update ticket");
      }
      load();
    },
    [load],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Tickets</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            AI reads every incoming message. Only real requests become
            tickets (greetings, &quot;ok&quot; and thanks are skipped). Students
            are never auto-replied.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ToggleChip
            label="Tickets"
            on={!!triage?.enabled}
            onChange={(v) => toggleSetting("enabled", v)}
            disabled={!canEditSettings || toggling !== null || triage === null}
          />
          <ToggleChip
            label="WhatsApp alert"
            on={!!triage?.alertEnabled}
            onChange={(v) => toggleSetting("alert_enabled", v)}
            disabled={
              !canEditSettings || toggling !== null || triage === null || !triage.enabled
            }
          />
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <Settings2 className="h-4 w-4" />
            Triage settings
          </Button>
        </div>
      </div>

      {triage?.enabled && hasAiKey === false ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-500">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          No AI key is saved (Settings → AI). Tickets are still created, but
          all as Medium priority and no HIGH alerts are sent.
        </div>
      ) : null}
      {triage?.enabled && triage.alertEnabled && !triage.hasAlert ? (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          <BellRing className="mt-0.5 h-4 w-4 shrink-0" />
          No alert number or template set: HIGH tickets show here but nobody is
          notified on WhatsApp. Set them in Triage settings.
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {(["active", "resolved", "all"] as StatusFilter[]).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={statusFilter === s ? "default" : "outline"}
            onClick={() => setStatusFilter(s)}
          >
            {s === "active" ? "Open" : s === "resolved" ? "Resolved" : "All"}
          </Button>
        ))}
        <span className="mx-1 h-5 w-px bg-border" />
        {(["all", "high", "normal", "low"] as const).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPriorityFilter(p)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
              priorityFilter === p
                ? p === "all"
                  ? "border-primary bg-primary/10 text-primary"
                  : PRIORITY_STYLE[p]
                : "border-border text-muted-foreground hover:bg-muted",
            )}
          >
            {p === "all" ? "All" : PRIORITY_LABEL[p]} ({counts[p]})
          </button>
        ))}
      </div>

      {error ? (
        <div className="flex h-48 flex-col items-center justify-center gap-2">
          <p className="text-sm text-destructive">
            {error.includes("schema cache")
              ? "The tickets tables don't exist yet. Run supabase/migrations/055_ticket_triage.sql in the Supabase SQL editor, then retry."
              : error}
          </p>
          <Button variant="outline" onClick={load}>
            Retry
          </Button>
        </div>
      ) : tickets === null ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : visible.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/40">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <TicketIcon className="h-6 w-6 text-primary" />
          </div>
          <p className="mt-3 text-sm font-medium text-foreground">No tickets here</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Turn on AI triage in &quot;Triage settings&quot; and new student
            messages will show up here.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {shown.map((t) => (
            <div key={t.id} className="space-y-3 p-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-start">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase",
                      PRIORITY_STYLE[t.priority],
                    )}
                  >
                    {PRIORITY_LABEL[t.priority]}
                  </span>
                  <span className="font-medium text-foreground">
                    {t.contacts?.name || t.contacts?.phone || "Unknown"}
                  </span>
                  {t.contacts?.name && t.contacts.phone ? (
                    <span className="text-xs text-muted-foreground">
                      {t.contacts.phone}
                    </span>
                  ) : null}
                  {t.category ? (
                    <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground capitalize">
                      {t.category}
                    </span>
                  ) : null}
                  {t.alert_sent_at ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] text-emerald-500"
                      title={`Alert sent ${new Date(t.alert_sent_at).toLocaleString()}`}
                    >
                      <BellRing className="h-3 w-3" /> Alert sent
                    </span>
                  ) : t.alert_error ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] text-destructive"
                      title={t.alert_error}
                    >
                      <AlertTriangle className="h-3 w-3" /> Alert failed
                    </span>
                  ) : null}
                </div>
                {t.summary ? (
                  <p className="text-sm text-foreground">{t.summary}</p>
                ) : null}
                {t.last_message_text ? (
                  <p className="line-clamp-2 text-sm text-muted-foreground">
                    “{t.last_message_text}”
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {/* Opened date first so an old ticket never reads as new. */}
                  Opened {formatDistanceToNow(new Date(t.created_at), { addSuffix: true })}
                  {Math.abs(new Date(t.last_message_at).getTime() - new Date(t.created_at).getTime()) > 60_000
                    ? ` · last update ${formatDistanceToNow(new Date(t.last_message_at), { addSuffix: true })}`
                    : ""}
                  {" · "}
                  {t.message_count} {t.message_count === 1 ? "message" : "messages"}
                  {t.reason ? ` · ${t.reason}` : ""}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <select
                  aria-label="Priority"
                  className={SELECT_CLASS}
                  value={t.priority}
                  onChange={(e) =>
                    updateTicket(t.id, { priority: e.target.value as Priority })
                  }
                >
                  <option value="high">High</option>
                  <option value="normal">Medium</option>
                  <option value="low">Low</option>
                </select>
                <select
                  aria-label="Status"
                  className={SELECT_CLASS}
                  value={t.status}
                  onChange={(e) =>
                    updateTicket(t.id, { status: e.target.value as Status })
                  }
                >
                  {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => router.push(`/inbox?c=${t.conversation_id}`)}
                >
                  <MessageSquare className="h-4 w-4" />
                  Open chat
                </Button>
                <Button
                  size="sm"
                  variant={openNotes.has(t.id) ? "default" : "outline"}
                  onClick={() => toggleNotes(t.id)}
                  aria-expanded={openNotes.has(t.id)}
                >
                  <StickyNote className="h-4 w-4" />
                  Notes{notesByTicket[t.id]?.length ? ` (${notesByTicket[t.id].length})` : ""}
                </Button>
              </div>
            </div>
            {openNotes.has(t.id) ? (
              <TicketNotes
                ticketId={t.id}
                notes={notesByTicket[t.id] ?? []}
                currentUserId={user?.id ?? null}
                isAdmin={canManageMembers}
                canWrite={canSendMessages}
                onChanged={load}
              />
            ) : null}
            </div>
          ))}
        </div>
      )}
      {error ? null : <Pagination {...pager} />}

      {accountId ? (
        <TriageSettingsDialog
          open={settingsOpen}
          onOpenChange={(o) => {
            setSettingsOpen(o);
            if (!o) loadTriage();
          }}
          accountId={accountId}
          canEdit={canEditSettings}
        />
      ) : null}
    </div>
  );
}

function ToggleChip({
  label,
  on,
  onChange,
  disabled,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn(
          "w-7 text-xs font-semibold",
          on ? "text-emerald-500" : "text-muted-foreground",
        )}
      >
        {on ? "ON" : "OFF"}
      </span>
      <Switch
        checked={on}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-label={`Turn ${label} on or off`}
      />
    </label>
  );
}
