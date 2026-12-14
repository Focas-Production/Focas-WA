"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export interface TicketNoteView {
  id: string;
  ticket_id: string;
  body: string;
  author_id: string | null;
  author_name: string | null;
  source: "crm" | "lms";
  created_at: string;
}

const MAX = 2000;

/** Internal staff notes for one ticket. Never sent to the student. */
export function TicketNotes({
  ticketId,
  notes,
  currentUserId,
  isAdmin,
  canWrite,
  onChanged,
}: {
  ticketId: string;
  notes: TicketNoteView[];
  currentUserId: string | null;
  isAdmin: boolean;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  async function add() {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    const res = await fetch(`/api/tickets/${ticketId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    setSaving(false);
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      toast.error(b.error ?? "Failed to add note");
      return;
    }
    setText("");
    onChanged();
  }

  async function remove(noteId: string) {
    if (!window.confirm("Delete this note?")) return;
    setDeleting(noteId);
    const res = await fetch(`/api/tickets/${ticketId}/notes/${noteId}`, { method: "DELETE" });
    setDeleting(null);
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      toast.error(b.error ?? "Failed to delete note");
      return;
    }
    onChanged();
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
      <p className="text-xs text-muted-foreground">
        Internal notes — only your team sees these (also shown in the LMS). The
        student never receives them.
      </p>

      {notes.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No notes yet.</p>
      ) : (
        <ul className="space-y-2">
          {notes.map((n) => {
            const canDelete =
              canWrite && (isAdmin || (!!currentUserId && n.author_id === currentUserId));
            return (
              <li key={n.id} className="rounded-md border border-border bg-card p-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm whitespace-pre-wrap text-foreground">{n.body}</p>
                  {canDelete ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0"
                      aria-label="Delete note"
                      disabled={deleting === n.id}
                      onClick={() => remove(n.id)}
                    >
                      {deleting === n.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                    </Button>
                  ) : null}
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {n.author_name || "Unknown"}
                  {n.source === "lms" ? " (LMS)" : ""} ·{" "}
                  {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {canWrite ? (
        <div className="space-y-1.5">
          <Textarea
            rows={2}
            maxLength={MAX}
            placeholder="Add a note, e.g. Called the student, payment link sent at 3pm."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add();
            }}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">
              Ctrl+Enter to save · {text.length}/{MAX}
            </span>
            <Button size="sm" onClick={add} disabled={saving || !text.trim()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Add note
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
