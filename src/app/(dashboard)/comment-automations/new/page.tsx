"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { Link2, MessageCircleReply, UserPlus, Wand2 } from "lucide-react"

import { CommentAutomationEditor } from "@/components/comment-automations/comment-automation-editor"
import {
  emptyCommentAutomationInput,
  type CommentAutomationInput,
} from "@/lib/comment-automations/types"

type PresetKey = "link" | "follow" | "reply" | "blank"

const PRESET_ICON = { link: Link2, follow: UserPlus, reply: MessageCircleReply, blank: Wand2 } as const

export default function NewCommentAutomationPage() {
  const t = useTranslations("CommentAutomations.presets")
  const [initial, setInitial] = useState<CommentAutomationInput | null>(null)

  if (initial) return <CommentAutomationEditor initial={initial} />

  // ManyChat-style starting points; every field stays editable. The
  // {{first_name}} placeholder is passed as an ICU argument because a
  // literal "{{" isn't valid inside a next-intl message.
  const p = (key: string) => t(key, { first: "{{first_name}}" })

  function build(key: PresetKey): CommentAutomationInput {
    const base = emptyCommentAutomationInput()
    switch (key) {
      case "link":
        return {
          ...base,
          name: p("link.name"),
          keywords: [p("link.keyword")],
          public_replies: [p("link.reply1"), p("link.reply2"), p("link.reply3")],
          dm_text: p("link.dm"),
          dm_button_title: p("link.button"),
          link_text: p("link.linkText"),
        }
      case "follow":
        return {
          ...base,
          name: p("follow.name"),
          keywords: [p("follow.keyword")],
          public_replies: [p("follow.reply1"), p("follow.reply2")],
          dm_text: p("follow.dm"),
          dm_button_title: p("follow.button"),
          link_text: p("follow.linkText"),
          require_follow: true,
          follow_gate_text: p("follow.gateText"),
          follow_gate_button: p("follow.gateButton"),
        }
      case "reply":
        return {
          ...base,
          name: p("reply.name"),
          match_mode: "any",
          public_replies: [p("reply.reply1"), p("reply.reply2"), p("reply.reply3")],
          dm_enabled: false,
          dm_button_title: "",
        }
      default:
        return { ...base, name: "" }
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(["link", "follow", "reply", "blank"] as PresetKey[]).map((key) => {
          const Icon = PRESET_ICON[key]
          return (
            <button
              key={key}
              type="button"
              onClick={() => setInitial(build(key))}
              className="group flex flex-col items-start rounded-xl border border-border bg-card p-5 text-left transition-colors hover:border-primary/50"
            >
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary group-hover:bg-primary/15">
                <Icon className="h-5 w-5" />
              </div>
              <div className="text-sm font-semibold text-foreground">{t(`${key}.title`)}</div>
              <p className="mt-1 text-xs text-muted-foreground">{t(`${key}.description`)}</p>
            </button>
          )
        })}
      </div>
    </div>
  )
}
