"use client"

import { use, useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"

import { CommentAutomationEditor } from "@/components/comment-automations/comment-automation-editor"
import type { CommentAutomation, CommentAutomationInput } from "@/lib/comment-automations/types"

/** DB row → editor state (nullable text fields become ''). */
function toInput(r: CommentAutomation): CommentAutomationInput {
  return {
    name: r.name,
    social_channel_id: r.social_channel_id,
    is_active: r.is_active,
    post_scope: r.post_scope,
    post_ids: r.post_ids ?? [],
    posts: r.posts ?? [],
    match_mode: r.match_mode,
    keywords: r.keywords ?? [],
    exclude_keywords: r.exclude_keywords ?? [],
    include_replies: r.include_replies,
    once_per_user: r.once_per_user,
    public_reply_enabled: r.public_reply_enabled,
    public_replies: r.public_replies ?? [],
    dm_enabled: r.dm_enabled,
    dm_text: r.dm_text ?? "",
    dm_button_title: r.dm_button_title ?? "",
    link_text: r.link_text ?? "",
    link_url: r.link_url ?? "",
    require_follow: r.require_follow,
    follow_gate_text: r.follow_gate_text ?? "",
    follow_gate_button: r.follow_gate_button ?? "",
    tag_ids: r.tag_ids ?? [],
  }
}

export default function EditCommentAutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const t = useTranslations("CommentAutomations.editor")
  const [initial, setInitial] = useState<CommentAutomationInput | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/comment-automations/${id}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (cancelled) return
        if (!res.ok) setError(body?.error ?? t("loadError"))
        else setInitial(toInput(body.automation))
      })
      .catch(() => !cancelled && setError(t("loadError")))
    return () => {
      cancelled = true
    }
  }, [id, t])

  if (error) return <p className="py-16 text-center text-sm text-destructive">{error}</p>
  if (!initial) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }
  return <CommentAutomationEditor id={id} initial={initial} />
}
