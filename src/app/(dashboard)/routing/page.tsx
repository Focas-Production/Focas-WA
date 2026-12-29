"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Loader2, Pencil, Plus, Trash2, Users } from "lucide-react"

import type { AccountMember } from "@/types"
import type { Team } from "@/lib/teams"
import { useCan } from "@/hooks/use-can"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { GatedButton } from "@/components/ui/gated-button"
import { Input } from "@/components/ui/input"

const nameOf = (m: AccountMember) => m.full_name || m.email || m.user_id

export default function RoutingPage() {
  const t = useTranslations("Routing")
  const canEdit = useCan("edit-settings")
  const [teams, setTeams] = useState<Team[] | null>(null)
  const [members, setMembers] = useState<AccountMember[]>([])
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState<Team | "new" | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Team | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [teamsRes, membersRes] = await Promise.all([
          fetch("/api/teams", { cache: "no-store" }),
          fetch("/api/account/members", { cache: "no-store" }),
        ])
        if (!teamsRes.ok || !membersRes.ok) throw new Error()
        const [a, b] = await Promise.all([teamsRes.json(), membersRes.json()])
        if (cancelled) return
        setTeams(a.teams)
        setMembers(b.members ?? [])
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/teams/${pendingDelete.id}`, { method: "DELETE" })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body?.error ?? t("deleteFailed"))
        return
      }
      setTeams((prev) => prev?.filter((x) => x.id !== pendingDelete.id) ?? prev)
      toast.success(t("deletedToast"))
    } catch {
      toast.error(t("deleteFailed"))
    } finally {
      setDeleting(false)
      setPendingDelete(null)
    }
  }

  if (failed) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-3">
        <p className="text-sm text-destructive">{t("loadFailed")}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          {t("retry")}
        </Button>
      </div>
    )
  }
  if (!teams) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <GatedButton
          canAct={canEdit}
          gateReason="manage teams"
          onClick={() => setEditing("new")}
          className="self-start"
        >
          <Plus className="h-4 w-4" />
          {t("add")}
        </GatedButton>
      </div>

      {teams.length === 0 ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/40 px-4 text-center">
          <Users className="h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {teams.map((team) => (
            <li key={team.id} className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Users className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-foreground">{team.name}</h2>
                {team.member_ids.length === 0 ? (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t("noMembers")}</p>
                ) : (
                  <p className="mt-1 break-words text-xs text-muted-foreground">
                    {team.member_ids
                      .map((id) => members.find((m) => m.user_id === id))
                      .map((m) => (m ? nameOf(m) : t("leftAccount")))
                      .join(", ")}
                  </p>
                )}
              </div>
              {canEdit && (
                <div className="flex shrink-0">
                  <Button variant="ghost" size="icon" aria-label={`${t("edit")}: ${team.name}`} onClick={() => setEditing(team)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("delete")}: ${team.name}`}
                    className="hover:text-destructive"
                    onClick={() => setPendingDelete(team)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <TeamDialog
          team={editing === "new" ? undefined : editing}
          members={members}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setTeams((prev) =>
              [...(prev ?? []).filter((x) => x.id !== saved.id), saved].sort((a, b) =>
                a.name.localeCompare(b.name),
              ),
            )
            setEditing(null)
            toast.success(t("savedToast"))
          }}
        />
      )}

      <Dialog open={!!pendingDelete} onOpenChange={(v) => !v && !deleting && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{t("deleteDesc", { name: pendingDelete?.name ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDelete(null)} disabled={deleting}>
              {t("cancel")}
            </Button>
            <Button variant="destructive" onClick={confirmDelete} disabled={deleting}>
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function TeamDialog({
  team,
  members,
  onClose,
  onSaved,
}: {
  team?: Team
  members: AccountMember[]
  onClose: () => void
  onSaved: (t: Team) => void
}) {
  const t = useTranslations("Routing")
  const [name, setName] = useState(team?.name ?? "")
  // Someone who left the account can no longer be saved as a member.
  const [ids, setIds] = useState<string[]>(
    (team?.member_ids ?? []).filter((id) => members.some((m) => m.user_id === id)),
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(team ? `/api/teams/${team.id}` : "/api/teams", {
        method: team ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, member_ids: ids }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setError(body?.error ?? t("saveFailed"))
      else onSaved(body.team as Team)
    } catch {
      setError(t("saveFailed"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{team ? t("editTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDesc")}</DialogDescription>
        </DialogHeader>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t("name")}</span>
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t("namePlaceholder")} />
        </label>
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-muted-foreground">{t("members")}</legend>
          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {members.map((m) => (
              <li key={m.user_id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/50">
                  <Checkbox
                    checked={ids.includes(m.user_id)}
                    onCheckedChange={(v) =>
                      setIds((prev) => (v ? [...prev, m.user_id] : prev.filter((x) => x !== m.user_id)))
                    }
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">{nameOf(m)}</span>
                  {m.role === "viewer" && (
                    <span className="text-[11px] text-muted-foreground">{t("viewerSkipped")}</span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("cancel")}
          </Button>
          <Button onClick={save} disabled={saving || !name.trim()}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
