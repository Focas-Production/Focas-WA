"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import {
  Activity,
  AtSign,
  Loader2,
  MessageCircleReply,
  MousePointerClick,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react"

import { useCan } from "@/hooks/use-can"
import { usePagedList } from "@/hooks/use-pagination"
import { cn } from "@/lib/utils"
import { formatRelative } from "@/lib/automations/trigger-meta"
import type { CommentAutomation } from "@/lib/comment-automations/types"
import { Button } from "@/components/ui/button"
import { GatedButton } from "@/components/ui/gated-button"
import { Pagination } from "@/components/ui/pagination"
import { Switch } from "@/components/ui/switch"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  ChannelBadge,
  PostThumb,
  StatTile,
  channelLabel,
  percent,
  type ChannelSummary,
} from "@/components/comment-automations/shared"

export default function CommentAutomationsPage() {
  const t = useTranslations("CommentAutomations.list")
  const router = useRouter()
  const canEdit = useCan("send-messages")
  const [rules, setRules] = useState<CommentAutomation[] | null>(null)
  const { shown, pager } = usePagedList("comment-automations", rules ?? [])
  const [channels, setChannels] = useState<ChannelSummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<CommentAutomation | null>(null)
  const [deleting, setDeleting] = useState(false)

  async function load() {
    const res = await fetch("/api/comment-automations")
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(body?.error ?? t("loadError"))
      return
    }
    setRules(body.automations ?? [])
    setChannels(body.channels ?? [])
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totals = useMemo(() => {
    const sum = (k: keyof CommentAutomation) => (rules ?? []).reduce((n, r) => n + ((r[k] as number) ?? 0), 0)
    return {
      matched: sum("comments_matched"),
      replies: sum("public_replies_sent"),
      dms: sum("dms_sent"),
      taps: sum("button_taps"),
    }
  }, [rules])

  async function toggle(rule: CommentAutomation, next: boolean) {
    setRules((prev) => prev?.map((r) => (r.id === rule.id ? { ...r, is_active: next } : r)) ?? prev)
    const res = await fetch(`/api/comment-automations/${rule.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ is_active: next }),
    })
    if (!res.ok) {
      setRules((prev) => prev?.map((r) => (r.id === rule.id ? { ...r, is_active: !next } : r)) ?? prev)
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? t("toasts.updateError"))
      return
    }
    toast.success(next ? t("toasts.activated") : t("toasts.paused"))
  }

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    const res = await fetch(`/api/comment-automations/${pendingDelete.id}`, { method: "DELETE" })
    setDeleting(false)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? t("toasts.deleteError"))
      return
    }
    toast.success(t("toasts.deleted"))
    setPendingDelete(null)
    load()
  }

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-destructive">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          {t("retry")}
        </Button>
      </div>
    )
  }

  if (rules === null) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  const connected = channels.filter((c) => c.status === "connected")
  const channelById = new Map(channels.map((c) => [c.id, c]))

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <GatedButton
          canAct={canEdit}
          gateReason="create comment automations"
          onClick={() => router.push("/comment-automations/new")}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {t("create")}
        </GatedButton>
      </div>

      {connected.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3">
          <div className="text-sm text-foreground">
            <div className="font-medium">{t("connectTitle")}</div>
            <div className="text-xs text-muted-foreground">{t("connectDesc")}</div>
          </div>
          <Link href="/settings?tab=social">
            <Button variant="outline" size="sm">{t("connect")}</Button>
          </Link>
        </div>
      )}

      {rules.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label={t("stats.matched")} value={totals.matched} />
          <StatTile label={t("stats.replies")} value={totals.replies} />
          <StatTile label={t("stats.dms")} value={totals.dms} hint={t("stats.ofMatched", { pct: percent(totals.dms, totals.matched) })} />
          <StatTile label={t("stats.taps")} value={totals.taps} hint={t("stats.tapRate", { pct: percent(totals.taps, totals.dms) })} />
        </div>
      )}

      {rules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/40 px-6 py-10">
          <div className="mx-auto max-w-2xl text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <MessageCircleReply className="h-6 w-6 text-primary" />
            </div>
            <p className="mt-3 text-base font-semibold text-foreground">{t("emptyTitle")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("emptyDesc")}</p>
          </div>
          <div className="mx-auto mt-6 grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              { icon: AtSign, title: t("how.comment"), desc: t("how.commentDesc") },
              { icon: Send, title: t("how.dm"), desc: t("how.dmDesc") },
              { icon: MousePointerClick, title: t("how.tap"), desc: t("how.tapDesc") },
            ].map(({ icon: Icon, title, desc }, i) => (
              <div key={i} className="rounded-lg border border-border bg-card p-4">
                <Icon className="h-5 w-5 text-primary" />
                <div className="mt-2 text-sm font-semibold text-foreground">{title}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">{desc}</div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-3">{t("colName")}</th>
                <th className="px-4 py-3">{t("colTrigger")}</th>
                <th className="px-4 py-3">{t("colStatus")}</th>
                <th className="px-4 py-3 text-right">{t("colMatched")}</th>
                <th className="px-4 py-3 text-right">{t("colDms")}</th>
                <th className="px-4 py-3 text-right">{t("colTaps")}</th>
                <th className="px-4 py-3">{t("colLast")}</th>
                <th className="px-4 py-3 text-right">{t("colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((rule) => {
                const ch = rule.social_channel_id ? channelById.get(rule.social_channel_id) : undefined
                return (
                  <tr key={rule.id} className="border-b border-border last:border-b-0 hover:bg-muted/40">
                    <td className="max-w-[240px] px-4 py-3 align-top">
                      <Link href={`/comment-automations/${rule.id}`} className="block truncate font-semibold text-primary hover:underline">
                        {rule.name}
                      </Link>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <ChannelBadge channel={rule.channel} className="h-4 w-4" />
                        {ch ? (
                          channelLabel(ch)
                        ) : (
                          <span className="text-destructive">{t("disconnected")}</span>
                        )}
                      </div>
                    </td>
                    <td className="max-w-[300px] px-4 py-3 align-top">
                      <div className="flex items-center gap-2">
                        {rule.post_scope === "specific" ? (
                          <div className="flex -space-x-2">
                            {rule.posts.slice(0, 3).map((p) => (
                              <PostThumb key={p.id} post={p} className="h-7 w-7 rounded-md border-2 border-card" />
                            ))}
                            {rule.posts.length > 3 && (
                              <span className="flex h-7 w-7 items-center justify-center rounded-md border-2 border-card bg-muted text-[10px] text-muted-foreground">
                                +{rule.posts.length - 3}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">{t("anyPost")}</span>
                        )}
                      </div>
                      <div className="mt-1 truncate text-xs text-muted-foreground">
                        {rule.match_mode === "keywords" && rule.keywords.length
                          ? rule.keywords.map((k) => `“${k}”`).join(", ")
                          : t("anyComment")}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={rule.is_active}
                          disabled={!canEdit}
                          onCheckedChange={(v) => toggle(rule, !!v)}
                          aria-label={rule.is_active ? t("pause") : t("activate")}
                        />
                        <span className={cn("text-xs font-medium", rule.is_active ? "text-primary" : "text-muted-foreground")}>
                          {rule.is_active ? t("on") : t("off")}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right align-top tabular-nums">{rule.comments_matched}</td>
                    <td className="px-4 py-3 text-right align-top tabular-nums">{rule.dms_sent}</td>
                    <td className="px-4 py-3 text-right align-top tabular-nums">
                      {rule.button_taps}
                      <div className="text-[11px] text-muted-foreground">{percent(rule.button_taps, rule.dms_sent)}</div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 align-top text-xs text-muted-foreground">
                      {rule.last_triggered_at ? formatRelative(rule.last_triggered_at) : t("never")}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center justify-end gap-0.5">
                        <IconLink href={`/comment-automations/${rule.id}`} label={t("edit")} icon={Pencil} />
                        <IconLink href={`/comment-automations/${rule.id}/activity`} label={t("activity")} icon={Activity} />
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => setPendingDelete(rule)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                            title={t("delete")}
                            aria-label={t("delete")}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination {...pager} />

      <Dialog open={!!pendingDelete} onOpenChange={(v) => !v && setPendingDelete(null)}>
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
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function IconLink({ href, label, icon: Icon }: { href: string; label: string; icon: typeof Pencil }) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Icon className="h-4 w-4" />
    </Link>
  )
}
