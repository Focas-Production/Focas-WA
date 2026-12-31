"use client"

import { use, useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { ArrowLeft, Check, ExternalLink, Loader2, MessageSquare, RefreshCw, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { formatRelative } from "@/lib/automations/trigger-meta"
import type {
  CommentAutomation,
  CommentAutomationEvent,
  CommentEventStatus,
} from "@/lib/comment-automations/types"
import { Button } from "@/components/ui/button"
import { Pagination } from "@/components/ui/pagination"
import { usePagination } from "@/hooks/use-pagination"
import { PostThumb, StatTile, percent } from "@/components/comment-automations/shared"

const STATUS_CLASS: Record<CommentEventStatus, string> = {
  completed: "border-primary/30 bg-primary/10 text-primary",
  partial: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  retry: "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-300",
  processing: "border-border bg-muted text-muted-foreground",
  skipped: "border-border bg-muted text-muted-foreground",
}

const FILTERS: ("all" | CommentEventStatus)[] = ["all", "completed", "partial", "failed", "retry", "skipped"]

function StepCell({ done, error, enabled }: { done: boolean; error: string | null; enabled: boolean }) {
  if (!enabled) return <span className="text-muted-foreground">—</span>
  if (done) return <Check className="h-4 w-4 text-primary" />
  if (error) {
    return (
      <span title={error} className="inline-flex cursor-help">
        <X className="h-4 w-4 text-destructive" />
      </span>
    )
  }
  return <span className="text-muted-foreground">·</span>
}

export default function CommentAutomationActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const t = useTranslations("CommentAutomations.activity")
  const [rule, setRule] = useState<CommentAutomation | null>(null)
  const [events, setEvents] = useState<CommentAutomationEvent[] | null>(null)
  const [total, setTotal] = useState(0)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all")
  const { page, pageSize, setPage, setPageSize } = usePagination("comment-activity", filter)
  // Only the newest request may fill the table.
  const request = useRef(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async () => {
      const mine = ++request.current
      setLoading(true)
      setError(null)
      try {
        const qs = new URLSearchParams({ page: String(page), limit: String(pageSize) })
        if (filter !== "all") qs.set("status", filter)
        const [eventsRes, ruleRes] = await Promise.all([
          fetch(`/api/comment-automations/${id}/events?${qs}`),
          fetch(`/api/comment-automations/${id}`),
        ])
        const body = await eventsRes.json().catch(() => ({}))
        if (mine !== request.current) return
        if (!eventsRes.ok) throw new Error(body?.error ?? t("loadError"))
        if (body.events.length === 0 && page > 0) {
          setPage(page - 1)
          return
        }
        setEvents(body.events)
        setTotal(body.total)
        if (ruleRes.ok) setRule((await ruleRes.json()).automation)
      } catch (err) {
        if (mine === request.current) setError(err instanceof Error ? err.message : t("loadError"))
      } finally {
        if (mine === request.current) setLoading(false)
      }
    },
    [id, filter, page, pageSize, setPage, t],
  )

  useEffect(() => {
    load()
  }, [load])

  const postThumb = (postId: string | null) => rule?.posts.find((p) => p.id === postId)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href={`/comment-automations/${id}`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={t("back")}
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-foreground">{t("title")}</h1>
            <p className="text-xs text-muted-foreground">{rule?.name ?? "…"}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => load()} disabled={loading}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          {t("refresh")}
        </Button>
      </div>

      {rule && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatTile label={t("stats.matched")} value={rule.comments_matched} />
          <StatTile label={t("stats.replies")} value={rule.public_replies_sent} />
          <StatTile label={t("stats.dms")} value={rule.dms_sent} />
          <StatTile label={t("stats.taps")} value={rule.button_taps} hint={percent(rule.button_taps, rule.dms_sent)} />
          <StatTile label={t("stats.links")} value={rule.links_sent} />
        </div>
      )}

      <div className="inline-flex flex-wrap rounded-lg border border-border bg-card p-0.5 text-xs">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={cn(
              "rounded-md px-3 py-1 font-medium transition-colors",
              filter === f ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`status.${f}`)}
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {events === null ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/40 py-12 text-center text-sm text-muted-foreground">
          {t("empty")}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[920px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-3">{t("colWhen")}</th>
                <th className="px-4 py-3">{t("colComment")}</th>
                <th className="px-4 py-3 text-center">{t("colReply")}</th>
                <th className="px-4 py-3 text-center">{t("colDm")}</th>
                <th className="px-4 py-3 text-center">{t("colTap")}</th>
                <th className="px-4 py-3 text-center">{t("colLink")}</th>
                <th className="px-4 py-3">{t("colStatus")}</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {events.map((e) => {
                const post = postThumb(e.post_id)
                const who = e.commenter_username ? `@${e.commenter_username}` : e.commenter_name || t("unknownUser")
                return (
                  <tr key={e.id} className="border-b border-border align-top last:border-b-0">
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground" title={new Date(e.created_at).toLocaleString()}>
                      {formatRelative(e.created_at)}
                    </td>
                    <td className="max-w-[360px] px-4 py-3">
                      <div className="flex items-start gap-2">
                        {post && <PostThumb post={post} className="h-9 w-9 shrink-0 rounded-md" />}
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-foreground">{who}</div>
                          <div className="line-clamp-2 text-xs text-muted-foreground">{e.comment_text || "—"}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="inline-flex">
                        <StepCell done={!!e.public_reply_id} error={e.public_reply_error} enabled={!!rule?.public_reply_enabled || !!e.public_reply_id || !!e.public_reply_error} />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="inline-flex">
                        <StepCell done={!!e.dm_message_id} error={e.dm_error} enabled={!!rule?.dm_enabled || !!e.dm_message_id || !!e.dm_error} />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center text-xs">
                      {e.button_tapped_at ? <Check className="mx-auto h-4 w-4 text-primary" /> : <span className="text-muted-foreground">—</span>}
                      {e.follow_gate_hits > 0 && (
                        <div className="mt-0.5 text-[10px] text-muted-foreground">{t("gateHits", { count: e.follow_gate_hits })}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {e.link_sent_at ? <Check className="mx-auto h-4 w-4 text-primary" /> : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium", STATUS_CLASS[e.status])}>
                        {t(`status.${e.status}`)}
                      </span>
                      {e.skip_reason && (
                        <div className="mt-0.5 text-[10px] text-muted-foreground">{t(`reasons.${e.skip_reason}`)}</div>
                      )}
                      {e.status === "retry" && e.next_attempt_at && (
                        <div className="mt-0.5 text-[10px] text-muted-foreground">
                          {t("retryAt", { time: new Date(e.next_attempt_at).toLocaleTimeString() })}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        {post?.permalink && (
                          <a
                            href={post.permalink}
                            target="_blank"
                            rel="noreferrer"
                            title={t("openPost")}
                            aria-label={t("openPost")}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        {e.conversation_id && (
                          <Link
                            href={`/inbox?c=${e.conversation_id}`}
                            title={t("openChat")}
                            aria-label={t("openChat")}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                          </Link>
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

      <Pagination
        page={page}
        pageSize={pageSize}
        total={total}
        setPage={setPage}
        setPageSize={setPageSize}
        disabled={loading}
      />
    </div>
  )
}
