"use client"

import { useCallback, useEffect, useState } from "react"
import { Check, Film, Loader2, RefreshCw } from "lucide-react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { CommentAutomationPost } from "@/lib/comment-automations/types"
import { PostThumb } from "./shared"

/**
 * Grid of a channel's recent posts / reels. Selection is controlled by
 * the parent as full post previews, so the rule can show thumbnails
 * later without calling Meta again.
 */
export function PostPicker({
  channelId,
  selected,
  onChange,
  max,
  disabled,
}: {
  channelId: string
  selected: CommentAutomationPost[]
  onChange: (next: CommentAutomationPost[]) => void
  max: number
  disabled?: boolean
}) {
  const t = useTranslations("CommentAutomations.picker")
  const [posts, setPosts] = useState<CommentAutomationPost[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (after: string | null) => {
      setLoading(true)
      setError(null)
      try {
        const qs = new URLSearchParams({ channel_id: channelId })
        if (after) qs.set("after", after)
        const res = await fetch(`/api/comment-automations/posts?${qs}`)
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body?.error ?? t("loadError"))
        setPosts((prev) => {
          const base = after ? prev : []
          const seen = new Set(base.map((p) => p.id))
          return [...base, ...((body.posts ?? []) as CommentAutomationPost[]).filter((p) => !seen.has(p.id))]
        })
        setCursor(body.next_cursor ?? null)
      } catch (err) {
        setError(err instanceof Error ? err.message : t("loadError"))
      } finally {
        setLoading(false)
      }
    },
    [channelId, t],
  )

  useEffect(() => {
    load(null)
  }, [load])

  const selectedIds = new Set(selected.map((p) => p.id))
  // Selected posts that aren't in the loaded pages (older posts, or a
  // post Meta no longer lists) stay visible so they can be removed.
  const missing = selected.filter((p) => !posts.some((x) => x.id === p.id))

  function toggle(post: CommentAutomationPost) {
    if (disabled) return
    if (selectedIds.has(post.id)) onChange(selected.filter((p) => p.id !== post.id))
    else if (selected.length < max) onChange([...selected, post])
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{t("selected", { count: selected.length })}</span>
        <button
          type="button"
          onClick={() => load(null)}
          disabled={loading}
          className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          {t("refresh")}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
        {[...missing, ...posts].map((post) => {
          const isSelected = selectedIds.has(post.id)
          const isVideo = post.media_type === "VIDEO" || post.media_type === "REEL"
          return (
            <button
              key={post.id}
              type="button"
              onClick={() => toggle(post)}
              disabled={disabled}
              title={post.caption ?? undefined}
              aria-pressed={isSelected}
              className={cn(
                "group relative aspect-square overflow-hidden rounded-lg border-2 transition-all",
                isSelected ? "border-primary" : "border-transparent hover:border-primary/40",
              )}
            >
              <PostThumb post={post} className="h-full w-full" />
              {isVideo && (
                <span className="absolute left-1 top-1 rounded bg-black/60 p-0.5 text-white">
                  <Film className="h-3 w-3" />
                </span>
              )}
              {isSelected && (
                <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="h-3 w-3" />
                </span>
              )}
              {post.caption && (
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-3 text-left text-[10px] text-white">
                  {post.caption}
                </span>
              )}
            </button>
          )
        })}
        {loading &&
          Array.from({ length: posts.length ? 2 : 10 }).map((_, i) => (
            <div key={`s${i}`} className="aspect-square animate-pulse rounded-lg bg-muted" />
          ))}
      </div>

      {!loading && !error && posts.length === 0 && (
        <p className="py-4 text-center text-xs text-muted-foreground">{t("empty")}</p>
      )}

      {cursor && (
        <div className="flex justify-center">
          <Button type="button" variant="outline" size="sm" onClick={() => load(cursor)} disabled={loading}>
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("loadMore")}
          </Button>
        </div>
      )}
    </div>
  )
}
