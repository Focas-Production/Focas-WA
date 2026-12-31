"use client"

import { useEffect, useMemo, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { FileText, Library, Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react"

import type { ReplyMaterial, ReplyMaterialKind } from "@/types"
import { useCan } from "@/hooks/use-can"
import { usePagedList } from "@/hooks/use-pagination"
import { MATERIAL_KINDS } from "@/lib/reply-materials/validate"
import { MaterialDialog } from "@/components/reply-materials/material-dialog"
import { MaterialMedia, MATERIAL_ICON } from "@/components/reply-materials/material-media"
import { LINKED, LINKED_KINDS, LinkedList, type LinkedKind } from "@/components/reply-materials/linked-list"
import { Button } from "@/components/ui/button"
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
import { Pagination } from "@/components/ui/pagination"
import { cn } from "@/lib/utils"

export default function ReplyMaterialsPage() {
  const t = useTranslations("ReplyMaterial")
  const canEdit = useCan("send-messages")
  const [materials, setMaterials] = useState<ReplyMaterial[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [kind, setKind] = useState<ReplyMaterialKind>("text")
  const [linked, setLinked] = useState<LinkedKind | null>(null)
  const [query, setQuery] = useState("")
  const [editing, setEditing] = useState<ReplyMaterial | "new" | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ReplyMaterial | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch("/api/reply-materials", { cache: "no-store" })
        if (!res.ok) throw new Error()
        const body = await res.json()
        if (!cancelled) setMaterials(body.materials)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (materials ?? []).filter(
      (m) =>
        m.kind === kind &&
        (!q || m.name.toLowerCase().includes(q) || (m.content_text ?? "").toLowerCase().includes(q)),
    )
  }, [materials, kind, query])
  const { shown, pager } = usePagedList("reply-materials", visible, [kind, query])

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/reply-materials/${pendingDelete.id}`, { method: "DELETE" })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body?.error ?? t("deleteFailed"))
        return
      }
      setMaterials((prev) => prev?.filter((m) => m.id !== pendingDelete.id) ?? prev)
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
  if (!materials) {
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
        {!linked && (
          <GatedButton
            canAct={canEdit}
            gateReason="add reply materials"
            onClick={() => setEditing("new")}
            className="self-start"
          >
            <Plus className="h-4 w-4" />
            {t("add")}
          </GatedButton>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:pb-0">
          {MATERIAL_KINDS.map((k) => {
            const Icon = MATERIAL_ICON[k]
            return (
              <button
                key={k}
                type="button"
                aria-pressed={!linked && k === kind}
                onClick={() => {
                  setKind(k)
                  setLinked(null)
                }}
                className={cn(
                  "inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  !linked && k === kind
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" />
                {t(`kinds.${k}`)}
                <span className="text-xs tabular-nums opacity-70">
                  {materials.filter((m) => m.kind === k).length}
                </span>
              </button>
            )
          })}
          {LINKED_KINDS.map((k) => {
            const Icon = LINKED[k].icon
            return (
              <button
                key={k}
                type="button"
                aria-pressed={k === linked}
                onClick={() => setLinked(k)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  k === linked
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" />
                {t(`linked.${k}`)}
              </button>
            )
          })}
        </div>
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="pl-8"
          />
        </div>
      </div>

      {linked ? (
        <LinkedList key={linked} kind={linked} query={query} />
      ) : visible.length === 0 ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/40 px-4 text-center">
          <Library className="h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{query.trim() ? t("noResults") : t("empty")}</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((m) => (
            <li key={m.id} className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
              {m.media_url && m.kind !== "document" && (
                <div className="border-b border-border bg-muted/40">
                  <MaterialMedia kind={m.kind} url={m.media_url} alt={m.name} />
                </div>
              )}
              <div className="flex flex-1 flex-col gap-2 p-4">
                <h2 className="break-words text-sm font-semibold text-foreground">{m.name}</h2>
                {m.kind === "document" && m.media_url && (
                  <a
                    href={m.media_url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{m.filename ?? t("openFile")}</span>
                  </a>
                )}
                {m.content_text && (
                  <p className="line-clamp-5 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {m.content_text}
                  </p>
                )}
                {canEdit && (
                  <div className="mt-auto flex justify-end gap-1 pt-1">
                    <Button variant="ghost" size="icon" aria-label={`${t("edit")}: ${m.name}`} onClick={() => setEditing(m)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`${t("delete")}: ${m.name}`}
                      className="hover:text-destructive"
                      onClick={() => setPendingDelete(m)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!linked && <Pagination {...pager} />}

      {editing && (
        <MaterialDialog
          material={editing === "new" ? undefined : editing}
          initialKind={kind}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setMaterials((prev) =>
              editing === "new"
                ? [saved, ...(prev ?? [])]
                : (prev ?? []).map((m) => (m.id === saved.id ? saved : m)),
            )
            setKind(saved.kind)
            setLinked(null)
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
