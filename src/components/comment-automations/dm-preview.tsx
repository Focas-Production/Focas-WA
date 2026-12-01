"use client"

import { Lock, MessageCircle } from "lucide-react"
import { useTranslations } from "next-intl"

import {
  buildTemplateVars,
  composeLinkMessage,
  composeOpeningDm,
  pickVariant,
  renderTemplate,
} from "@/lib/comment-automations/match"
import type { CommentAutomationInput } from "@/lib/comment-automations/types"
import { cn } from "@/lib/utils"

const SAMPLE_VARS = buildTemplateVars({ username: "jane.doe", name: "Jane Doe" })

function Bubble({ side, children, className }: { side: "in" | "out"; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex", side === "out" ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] leading-snug",
          side === "out" ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md bg-muted text-foreground",
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** Live preview of what the commenter sees, rendered with sample values. */
export function DmPreview({
  rule,
  channel,
  accountLabel,
}: {
  rule: CommentAutomationInput
  channel: "instagram" | "messenger" | null
  accountLabel: string
}) {
  const t = useTranslations("CommentAutomations.preview")
  const sampleComment = rule.match_mode === "keywords" && rule.keywords[0] ? rule.keywords[0] : t("sampleComment")
  const publicReply = rule.public_reply_enabled ? pickVariant(rule.public_replies, () => 0) : null
  const dm = rule.dm_enabled ? composeOpeningDm(rule, "preview", SAMPLE_VARS) : null
  const link = composeLinkMessage(rule, SAMPLE_VARS)
  const gated = rule.require_follow && channel === "instagram" && !!dm?.button

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-card p-4">
        <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <MessageCircle className="h-3.5 w-3.5" />
          {t("comments")}
        </div>
        <div className="space-y-3 text-[13px]">
          <div className="flex gap-2">
            <div className="h-7 w-7 shrink-0 rounded-full bg-gradient-to-br from-pink-400 to-orange-300" />
            <div>
              <span className="font-semibold">jane.doe</span> <span className="text-foreground">{sampleComment}</span>
            </div>
          </div>
          {publicReply ? (
            <div className="ml-9 flex gap-2">
              <div className="h-6 w-6 shrink-0 rounded-full bg-primary/30" />
              <div>
                <span className="font-semibold">{accountLabel}</span>{" "}
                <span className="text-foreground">{renderTemplate(publicReply, SAMPLE_VARS)}</span>
              </div>
            </div>
          ) : (
            <p className="ml-9 text-xs italic text-muted-foreground">{t("noPublicReply")}</p>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>{t("dm")}</span>
          <span className="font-normal">{accountLabel}</span>
        </div>
        {!dm ? (
          <p className="text-xs italic text-muted-foreground">{t("noDm")}</p>
        ) : (
          <div className="space-y-2">
            {dm.text ? <Bubble side="out">{dm.text}</Bubble> : <p className="text-xs italic text-muted-foreground">{t("emptyDm")}</p>}
            {dm.button && (
              <>
                <div className="flex justify-end">
                  <span className="rounded-full border border-primary px-3 py-1 text-xs font-medium text-primary">
                    {dm.button.title}
                  </span>
                </div>
                <Bubble side="in">{dm.button.title}</Bubble>
                {gated && (
                  <div className="flex items-center gap-1.5 py-1 text-[11px] text-muted-foreground">
                    <Lock className="h-3 w-3" />
                    {t("followCheck")}
                  </div>
                )}
                {link ? <Bubble side="out">{link}</Bubble> : <p className="text-xs italic text-muted-foreground">{t("emptyLink")}</p>}
              </>
            )}
          </div>
        )}
      </div>
      <p className="text-center text-[11px] text-muted-foreground">{t("sampleNote")}</p>
    </div>
  )
}
