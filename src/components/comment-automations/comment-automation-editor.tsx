"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import {
  AlertTriangle,
  ArrowLeft,
  Info,
  Loader2,
  Plus,
  Save,
  Trash2,
  Zap,
} from "lucide-react"

import { createClient } from "@/lib/supabase/client"
import { useCan } from "@/hooks/use-can"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { activationIssues, isHttpUrl } from "@/lib/comment-automations/validate"
import {
  COMMENT_AUTOMATION_LIMITS as L,
  type CommentAutomationInput,
} from "@/lib/comment-automations/types"
import { CHANNEL_SUMMARY_COLUMNS } from "@/lib/comment-automations/server"
import {
  ChannelBadge,
  ChipInput,
  SectionCard,
  Segmented,
  channelLabel,
  type ChannelSummary,
} from "./shared"
import { PostPicker } from "./post-picker"
import { DmPreview } from "./dm-preview"

interface TagRow {
  id: string
  name: string
  color: string
}

function Field({
  label,
  hint,
  counter,
  children,
}: {
  label: string
  hint?: string
  counter?: { value: number; max: number }
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label className="text-xs font-medium text-foreground">{label}</Label>
        {counter && (
          <span className={cn("text-[11px] tabular-nums", counter.value > counter.max ? "text-destructive" : "text-muted-foreground")}>
            {counter.value}/{counter.max}
          </span>
        )}
      </div>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <div className="text-sm text-foreground">{label}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      <Switch checked={checked} onCheckedChange={(v) => onChange(!!v)} disabled={disabled} aria-label={label} />
    </div>
  )
}

export function CommentAutomationEditor({
  id,
  initial,
}: {
  /** Undefined when creating. */
  id?: string
  initial: CommentAutomationInput
}) {
  const t = useTranslations("CommentAutomations.editor")
  const router = useRouter()
  const canEdit = useCan("send-messages")
  const readOnly = !canEdit

  const [rule, setRule] = useState<CommentAutomationInput>(initial)
  const [channels, setChannels] = useState<ChannelSummary[] | null>(null)
  const [tags, setTags] = useState<TagRow[]>([])
  const [saving, setSaving] = useState<"draft" | "activate" | null>(null)
  const [serverIssues, setServerIssues] = useState<string[]>([])

  useEffect(() => {
    const supabase = createClient()
    Promise.all([
      supabase.from("social_channels").select(CHANNEL_SUMMARY_COLUMNS).order("created_at"),
      supabase.from("tags").select("id, name, color").order("name"),
    ]).then(([ch, tg]) => {
      const list = ((ch.data ?? []) as ChannelSummary[]).filter((c) => c.status === "connected")
      setChannels(list)
      setTags((tg.data ?? []) as TagRow[])
      // Preselect the first Instagram (else any) channel — new rules only;
      // an existing rule whose channel was disconnected must be re-pointed
      // deliberately.
      if (id) return
      setRule((r) =>
        r.social_channel_id || list.length === 0
          ? r
          : { ...r, social_channel_id: (list.find((c) => c.channel === "instagram") ?? list[0]).id },
      )
    })
  }, [id])

  const set = <K extends keyof CommentAutomationInput>(key: K, value: CommentAutomationInput[K]) =>
    setRule((r) => ({ ...r, [key]: value }))

  const channel = channels?.find((c) => c.id === rule.social_channel_id) ?? null
  const isInstagram = channel?.channel === "instagram"
  const issues = useMemo(() => {
    const list = activationIssues(rule, channel?.channel ?? null)
    if (!rule.name.trim()) list.unshift(t("issues.name"))
    if (rule.link_url?.trim() && !isHttpUrl(rule.link_url.trim())) list.push(t("issues.url"))
    return list
  }, [rule, channel, t])

  async function save(activate: boolean) {
    if (!rule.name.trim()) {
      toast.error(t("issues.name"))
      return
    }
    setSaving(activate ? "activate" : "draft")
    setServerIssues([])
    const payload = {
      ...rule,
      // A live rule stays live on save; the server rejects (with the
      // issues list) rather than silently pausing it.
      is_active: activate ? true : id ? rule.is_active : false,
      post_ids: rule.post_scope === "specific" ? rule.posts.map((p) => p.id) : [],
      posts: rule.post_scope === "specific" ? rule.posts : [],
      require_follow: isInstagram ? rule.require_follow : false,
    }
    try {
      const res = await fetch(id ? `/api/comment-automations/${id}` : "/api/comment-automations", {
        method: id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setServerIssues(body?.issues ?? [body?.error ?? t("toasts.saveError")])
        toast.error(body?.error ?? t("toasts.saveError"))
        return
      }
      toast.success(activate ? t("toasts.activated") : t("toasts.saved"))
      if (!id) router.replace(`/comment-automations/${body.automation.id}`)
      else setRule((r) => ({ ...r, is_active: body.automation.is_active }))
    } finally {
      setSaving(null)
    }
  }

  const accountLabel = channel ? channelLabel(channel) : t("yourAccount")

  return (
    <div className="space-y-6 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/comment-automations"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={t("back")}
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl leading-8 font-semibold tracking-tight text-foreground sm:text-2xl">{id ? t("editTitle") : t("newTitle")}</h1>
            <p className="text-xs text-muted-foreground">{t("subtitle")}</p>
          </div>
        </div>
        {id && (
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-xs font-medium",
                rule.is_active ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-muted-foreground",
              )}
            >
              {rule.is_active ? t("live") : t("draft")}
            </span>
            <Button variant="outline" size="sm" onClick={() => router.push(`/comment-automations/${id}/activity`)}>
              {t("viewActivity")}
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          {/* 1. Account + posts */}
          <SectionCard step={1} title={t("where.title")} description={t("where.description")}>
            <Field label={t("name")} counter={{ value: rule.name.length, max: L.nameMax }}>
              <Input
                value={rule.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder={t("namePlaceholder")}
                disabled={readOnly}
                maxLength={L.nameMax}
              />
            </Field>

            <Field label={t("where.account")}>
              {channels === null ? (
                <div className="h-14 animate-pulse rounded-lg bg-muted" />
              ) : channels.length === 0 ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                  {t("where.noChannels")}
                  <Link href="/settings?tab=social" className="shrink-0 font-medium text-primary hover:underline">
                    {t("where.connect")}
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {channels.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={readOnly}
                      onClick={() =>
                        setRule((r) =>
                          r.social_channel_id === c.id
                            ? r
                            : { ...r, social_channel_id: c.id, posts: [], post_ids: [] },
                        )
                      }
                      className={cn(
                        "flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors",
                        rule.social_channel_id === c.id
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/40",
                      )}
                    >
                      <ChannelBadge channel={c.channel} className="h-7 w-7" />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-foreground">{channelLabel(c)}</div>
                        <div className="text-xs text-muted-foreground">
                          {c.channel === "instagram" ? t("where.instagram") : t("where.facebook")}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Field>

            <Field label={t("where.posts")}>
              <Segmented
                value={rule.post_scope}
                onChange={(v) => set("post_scope", v)}
                disabled={readOnly}
                options={[
                  { value: "specific", label: t("where.specific") },
                  { value: "any", label: t("where.any") },
                ]}
              />
            </Field>
            {rule.post_scope === "specific" && rule.social_channel_id && (
              <PostPicker
                channelId={rule.social_channel_id}
                selected={rule.posts}
                onChange={(posts) => setRule((r) => ({ ...r, posts, post_ids: posts.map((p) => p.id) }))}
                max={L.postsMax}
                disabled={readOnly}
              />
            )}
            {rule.post_scope === "any" && (
              <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t("where.anyHint")}
              </p>
            )}
          </SectionCard>

          {/* 2. Trigger */}
          <SectionCard step={2} title={t("trigger.title")} description={t("trigger.description")}>
            <Segmented
              value={rule.match_mode}
              onChange={(v) => set("match_mode", v)}
              disabled={readOnly}
              options={[
                { value: "keywords", label: t("trigger.keywords") },
                { value: "any", label: t("trigger.anyComment") },
              ]}
            />
            {rule.match_mode === "keywords" && (
              <Field label={t("trigger.keywordsLabel")} hint={t("trigger.keywordsHint")}>
                <ChipInput
                  values={rule.keywords}
                  onChange={(v) => set("keywords", v)}
                  placeholder={t("trigger.keywordsPlaceholder")}
                  max={L.keywordsMax}
                  maxLength={L.keywordLengthMax}
                  disabled={readOnly}
                  ariaLabel={t("trigger.keywordsLabel")}
                />
              </Field>
            )}
            <Field label={t("trigger.excludeLabel")} hint={t("trigger.excludeHint")}>
              <ChipInput
                values={rule.exclude_keywords}
                onChange={(v) => set("exclude_keywords", v)}
                placeholder={t("trigger.excludePlaceholder")}
                max={L.keywordsMax}
                maxLength={L.keywordLengthMax}
                disabled={readOnly}
                tone="destructive"
                ariaLabel={t("trigger.excludeLabel")}
              />
            </Field>
            <ToggleRow
              label={t("trigger.includeReplies")}
              hint={t("trigger.includeRepliesHint")}
              checked={rule.include_replies}
              onChange={(v) => set("include_replies", v)}
              disabled={readOnly}
            />
          </SectionCard>

          {/* 3. Public reply */}
          <SectionCard
            step={3}
            title={t("publicReply.title")}
            description={t("publicReply.description")}
            muted={!rule.public_reply_enabled}
            action={
              <Switch
                checked={rule.public_reply_enabled}
                onCheckedChange={(v) => set("public_reply_enabled", !!v)}
                disabled={readOnly}
                aria-label={t("publicReply.title")}
              />
            }
          >
            {rule.public_reply_enabled && (
              <>
                {(rule.public_replies.length ? rule.public_replies : [""]).map((reply, i, arr) => (
                  <div key={i} className="flex items-start gap-2">
                    <Textarea
                      value={reply}
                      rows={2}
                      maxLength={L.publicReplyLengthMax}
                      disabled={readOnly}
                      placeholder={t("publicReply.placeholder")}
                      onChange={(e) => {
                        const next = [...arr]
                        next[i] = e.target.value
                        set("public_replies", next)
                      }}
                    />
                    {arr.length > 1 && !readOnly && (
                      <button
                        type="button"
                        onClick={() => set("public_replies", arr.filter((_, j) => j !== i))}
                        className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        aria-label={t("publicReply.remove")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                ))}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={readOnly || rule.public_replies.length >= L.publicRepliesMax}
                    onClick={() =>
                      set("public_replies", [...(rule.public_replies.length ? rule.public_replies : [""]), ""])
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t("publicReply.add")}
                  </Button>
                  <span className="text-[11px] text-muted-foreground">{t("publicReply.hint", { vars: "{{first_name}} {{username}}" })}</span>
                </div>
              </>
            )}
          </SectionCard>

          {/* 4. DM */}
          <SectionCard
            step={4}
            title={t("dm.title")}
            description={t("dm.description")}
            muted={!rule.dm_enabled}
            action={
              <Switch
                checked={rule.dm_enabled}
                onCheckedChange={(v) => set("dm_enabled", !!v)}
                disabled={readOnly}
                aria-label={t("dm.title")}
              />
            }
          >
            {rule.dm_enabled && (
              <>
                <Field label={t("dm.text")} counter={{ value: rule.dm_text?.length ?? 0, max: L.dmTextMax }}>
                  <Textarea
                    value={rule.dm_text ?? ""}
                    rows={3}
                    maxLength={L.dmTextMax}
                    disabled={readOnly}
                    placeholder={t("dm.textPlaceholder", { first: "{{first_name}}" })}
                    onChange={(e) => set("dm_text", e.target.value)}
                  />
                </Field>
                <Field
                  label={t("dm.button")}
                  hint={t("dm.buttonHint")}
                  counter={{ value: rule.dm_button_title?.length ?? 0, max: L.buttonTitleMax }}
                >
                  <Input
                    value={rule.dm_button_title ?? ""}
                    maxLength={L.buttonTitleMax}
                    disabled={readOnly}
                    placeholder={t("dm.buttonPlaceholder")}
                    onChange={(e) => set("dm_button_title", e.target.value)}
                  />
                </Field>

                <div className="space-y-3 rounded-lg border border-border bg-background/50 p-3">
                  <div className="text-xs font-medium text-foreground">
                    {rule.dm_button_title?.trim() ? t("dm.afterTap") : t("dm.inlineLink")}
                  </div>
                  <Field label={t("dm.linkText")} counter={{ value: rule.link_text?.length ?? 0, max: L.dmTextMax }}>
                    <Textarea
                      value={rule.link_text ?? ""}
                      rows={2}
                      maxLength={L.dmTextMax}
                      disabled={readOnly}
                      placeholder={t("dm.linkTextPlaceholder")}
                      onChange={(e) => set("link_text", e.target.value)}
                    />
                  </Field>
                  <Field label={t("dm.linkUrl")}>
                    <Input
                      value={rule.link_url ?? ""}
                      type="url"
                      inputMode="url"
                      maxLength={L.urlMax}
                      disabled={readOnly}
                      placeholder="https://"
                      aria-invalid={!!rule.link_url?.trim() && !isHttpUrl(rule.link_url.trim())}
                      onChange={(e) => set("link_url", e.target.value)}
                    />
                  </Field>
                </div>

                {isInstagram && (
                  <div className="space-y-3 rounded-lg border border-border bg-background/50 p-3">
                    <ToggleRow
                      label={t("dm.followGate")}
                      hint={t("dm.followGateHint")}
                      checked={rule.require_follow}
                      onChange={(v) => set("require_follow", v)}
                      disabled={readOnly || !rule.dm_button_title?.trim()}
                    />
                    {!rule.dm_button_title?.trim() && (
                      <p className="text-[11px] text-muted-foreground">{t("dm.followGateNeedsButton")}</p>
                    )}
                    {rule.require_follow && (
                      <>
                        <Field label={t("dm.followGateText")}>
                          <Textarea
                            value={rule.follow_gate_text ?? ""}
                            rows={2}
                            maxLength={L.dmTextMax}
                            disabled={readOnly}
                            placeholder={t("dm.followGateTextPlaceholder")}
                            onChange={(e) => set("follow_gate_text", e.target.value)}
                          />
                        </Field>
                        <Field label={t("dm.followGateButton")} counter={{ value: rule.follow_gate_button?.length ?? 0, max: L.buttonTitleMax }}>
                          <Input
                            value={rule.follow_gate_button ?? ""}
                            maxLength={L.buttonTitleMax}
                            disabled={readOnly}
                            placeholder={t("dm.followGateButtonPlaceholder")}
                            onChange={(e) => set("follow_gate_button", e.target.value)}
                          />
                        </Field>
                      </>
                    )}
                  </div>
                )}
                <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t("dm.metaRules")}
                </p>
              </>
            )}
          </SectionCard>

          {/* 5. Rules + CRM */}
          <SectionCard step={5} title={t("advanced.title")} description={t("advanced.description")}>
            <ToggleRow
              label={t("advanced.oncePerUser")}
              hint={t("advanced.oncePerUserHint")}
              checked={rule.once_per_user}
              onChange={(v) => set("once_per_user", v)}
              disabled={readOnly}
            />
            <Field label={t("advanced.tags")} hint={t("advanced.tagsHint")}>
              {tags.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("advanced.noTags")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {tags.map((tag) => {
                    const on = rule.tag_ids.includes(tag.id)
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={readOnly || (!on && rule.tag_ids.length >= L.tagsMax)}
                        onClick={() =>
                          set("tag_ids", on ? rule.tag_ids.filter((x) => x !== tag.id) : [...rule.tag_ids, tag.id])
                        }
                        aria-pressed={on}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors disabled:opacity-50",
                          on ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tag.color }} />
                        {tag.name}
                      </button>
                    )
                  })}
                </div>
              )}
            </Field>
          </SectionCard>
        </div>

        <aside className="space-y-4 xl:sticky xl:top-4 xl:self-start">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("preview")}</div>
          <DmPreview rule={rule} channel={channel?.channel ?? null} accountLabel={accountLabel} />
          {(issues.length > 0 || serverIssues.length > 0) && (
            <div className="rounded-xl border border-warning/30 bg-warning/5 p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-warning">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t("issues.title")}
              </div>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                {[...new Set([...serverIssues, ...issues])].map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      {!readOnly && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 backdrop-blur lg:left-60">
          <div className="mx-auto flex max-w-7xl items-center justify-end gap-2 px-6 py-3">
            {issues.length > 0 && (
              <span className="mr-auto hidden text-xs text-muted-foreground sm:inline">
                {t("issues.count", { count: issues.length })}
              </span>
            )}
            <Button variant="outline" onClick={() => save(false)} disabled={!!saving}>
              {saving === "draft" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {rule.is_active && id ? t("saveChanges") : t("saveDraft")}
            </Button>
            {!(rule.is_active && id) && (
              <Button onClick={() => save(true)} disabled={!!saving || issues.length > 0}>
                {saving === "activate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                {t("activate")}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
