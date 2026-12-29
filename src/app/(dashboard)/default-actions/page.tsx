"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Copy, Loader2, Plus, X } from "lucide-react"

import type { ReplyMaterial } from "@/types"
import type { Team } from "@/lib/teams"
import { useCan } from "@/hooks/use-can"
import { MaterialSelect } from "@/components/reply-materials/material-select"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import {
  DEFAULT_ACTION_CHANNELS,
  REPLY_ACTIONS,
  WAITING_MINUTES,
  type ChannelActions,
  type DefaultActionChannel,
  type DefaultActionSettings,
  type ReplyAction,
} from "@/lib/automations/default-actions"
import { WEEKDAYS, type Weekday, type WorkingHours } from "@/lib/automations/schedule"
import { browserTimeZone, timeZoneOptions } from "@/lib/automations/time-zones"
import { cn } from "@/lib/utils"

/** Monday first, the way opening hours are usually written. */
const DAYS: Weekday[] = [...WEEKDAYS.slice(1), WEEKDAYS[0]]
const SELECT =
  "w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
const CHANNEL_NAMES = { whatsapp: "WhatsApp", instagram: "Instagram", messenger: "Messenger" }

export default function DefaultActionsPage() {
  const t = useTranslations("DefaultActions")
  const canEdit = useCan("edit-settings")
  const [saved, setSaved] = useState<DefaultActionSettings | null>(null)
  const [draft, setDraft] = useState<DefaultActionSettings | null>(null)
  const [materials, setMaterials] = useState<ReplyMaterial[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [channel, setChannel] = useState<DefaultActionChannel>("whatsapp")

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, m, tm] = await Promise.all(
          ["/api/default-actions", "/api/reply-materials", "/api/teams"].map(async (url) => {
            const res = await fetch(url, { cache: "no-store" })
            if (!res.ok) throw new Error()
            return res.json()
          }),
        )
        if (cancelled) return
        const settings: DefaultActionSettings = s.settings ?? {
          timezone: browserTimeZone() ?? "UTC",
          working_hours: null,
          actions: {},
        }
        setSaved(settings)
        setDraft(settings)
        setMaterials(m.materials)
        setTeams(tm.teams)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const dirty = useMemo(() => JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])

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
  if (!draft) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  const actions: ChannelActions = draft.actions[channel] ?? {}
  function patch<K extends keyof ChannelActions>(key: K, value: ChannelActions[K]) {
    setDraft((d) =>
      d && {
        ...d,
        actions: {
          ...d.actions,
          [channel]: { ...d.actions[channel], [key]: { ...d.actions[channel]?.[key], ...value } },
        },
      },
    )
  }

  async function save() {
    setSaving(true)
    try {
      const res = await fetch("/api/default-actions", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body?.error ?? t("saveFailed"))
        return
      }
      setSaved(body.settings)
      setDraft(body.settings)
      toast.success(t("savedToast"))
    } catch {
      toast.error(t("saveFailed"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-24">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        {!canEdit && <p className="mt-2 text-sm text-amber-600 dark:text-amber-400">{t("readOnly")}</p>}
      </div>

      <WorkingHoursCard
        settings={draft}
        disabled={!canEdit}
        onChange={(p) => setDraft((d) => d && { ...d, ...p })}
      />

      <section className="space-y-3">
        <div role="tablist" aria-label={t("channel")} className="flex gap-1 overflow-x-auto border-b border-border">
          {DEFAULT_ACTION_CHANNELS.map((c) => (
            <button
              key={c}
              type="button"
              role="tab"
              aria-selected={c === channel}
              onClick={() => setChannel(c)}
              className={cn(
                "-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors",
                c === channel
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {CHANNEL_NAMES[c]}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t("orderHint")}</p>

        {REPLY_ACTIONS.map((key: ReplyAction) => {
          const a = actions[key] ?? {}
          return (
            <ActionCard
              key={`${channel}-${key}`}
              title={t(`actions.${key}.title`)}
              hint={t(`actions.${key}.hint`)}
              enabled={!!a.enabled}
              disabled={!canEdit}
              onToggle={(enabled) => patch(key, { enabled })}
            >
              {key === "waiting" && (
                <label className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                  {t("waitAtLeast")}
                  <Input
                    type="number"
                    min={WAITING_MINUTES.min}
                    max={WAITING_MINUTES.max}
                    disabled={!canEdit}
                    value={a.minutes ?? WAITING_MINUTES.default}
                    onChange={(e) => patch(key, { minutes: e.target.value === "" ? 0 : Number(e.target.value) })}
                    className="w-24"
                  />
                  {t("minutes")}
                </label>
              )}
              <MaterialSelect
                value={a.material_id ?? ""}
                materials={materials}
                disabled={!canEdit}
                onChange={(material_id) => patch(key, { material_id })}
                onCreated={(m) => setMaterials((prev) => [m, ...prev])}
              />
              {key === "off_hours" && (
                <>
                  <label className="flex items-center gap-3 text-sm text-foreground">
                    <Switch
                      checked={!!a.always}
                      disabled={!canEdit}
                      onCheckedChange={(v) => patch(key, { always: !!v })}
                    />
                    {t("alwaysOffHours")}
                  </label>
                  {!draft.working_hours && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">{t("needsHours")}</p>
                  )}
                </>
              )}
            </ActionCard>
          )
        })}

        <ActionCard
          title={t("actions.reopen.title")}
          hint={t("actions.reopen.hint")}
          enabled={!!actions.reopen?.enabled}
          disabled={!canEdit}
          onToggle={(enabled) => patch("reopen", { enabled })}
        >
          <label className="flex items-center gap-3 text-sm text-foreground">
            <Switch
              checked={actions.reopen?.keep_assignee !== false}
              disabled={!canEdit}
              onCheckedChange={(v) => patch("reopen", { keep_assignee: !!v })}
            />
            {t("keepAssignee")}
          </label>
        </ActionCard>

        <ActionCard
          title={t("actions.route_new.title")}
          hint={t("actions.route_new.hint")}
          enabled={!!actions.route_new?.enabled}
          disabled={!canEdit}
          onToggle={(enabled) => patch("route_new", { enabled })}
        >
          <select
            value={actions.route_new?.team_id ?? ""}
            disabled={!canEdit}
            aria-label={t("selectTeam")}
            onChange={(e) => patch("route_new", { team_id: e.target.value })}
            className={SELECT}
          >
            <option value="">{t("selectTeam")}</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
          {teams.length === 0 && (
            <Link href="/routing" className="text-xs font-medium text-primary hover:underline">
              {t("createTeam")}
            </Link>
          )}
        </ActionCard>
      </section>

      {canEdit && dirty && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 py-3 backdrop-blur lg:left-60">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">{t("unsaved")}</span>
            <div className="flex gap-2">
              <Button variant="ghost" disabled={saving} onClick={() => setDraft(saved)}>
                {t("discard")}
              </Button>
              <Button disabled={saving} onClick={save}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("save")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ActionCard({
  title,
  hint,
  enabled,
  disabled,
  onToggle,
  children,
}: {
  title: string
  hint: string
  enabled: boolean
  disabled: boolean
  onToggle: (v: boolean) => void
  children: ReactNode
}) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", enabled ? "border-primary/40" : "border-border")}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
        </div>
        <Switch checked={enabled} disabled={disabled} onCheckedChange={(v) => onToggle(!!v)} aria-label={title} />
      </div>
      {enabled && <div className="mt-4 space-y-3 border-t border-border pt-4">{children}</div>}
    </div>
  )
}

function WorkingHoursCard({
  settings,
  disabled,
  onChange,
}: {
  settings: DefaultActionSettings
  disabled: boolean
  onChange: (p: Partial<DefaultActionSettings>) => void
}) {
  const t = useTranslations("DefaultActions")
  const hours = settings.working_hours

  function setDay(day: Weekday, ranges: [string, string][]) {
    onChange({ working_hours: { ...hours, [day]: ranges } })
  }

  function toggle(on: boolean) {
    const weekday: WorkingHours = {}
    for (const day of DAYS.slice(0, 5)) weekday[day] = [["09:00", "18:00"]]
    onChange({ working_hours: on ? weekday : null })
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{t("hoursTitle")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("hoursHint")}</p>
        </div>
        <Switch checked={!!hours} disabled={disabled} onCheckedChange={(v) => toggle(!!v)} aria-label={t("hoursTitle")} />
      </div>
      {hours && (
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <label className="block space-y-1 sm:max-w-xs">
            <span className="text-xs font-medium text-muted-foreground">{t("timezone")}</span>
            <select
              value={settings.timezone}
              disabled={disabled}
              onChange={(e) => onChange({ timezone: e.target.value })}
              className={SELECT}
            >
              {timeZoneOptions(settings.timezone).map((tz) => (
                <option key={tz}>{tz}</option>
              ))}
            </select>
          </label>
          <ul className="divide-y divide-border">
            {DAYS.map((day) => {
              const ranges = hours[day] ?? []
              return (
                <li key={day} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start">
                  <label className="flex w-40 shrink-0 items-center gap-3 text-sm font-medium text-foreground sm:h-9">
                    <Switch
                      checked={ranges.length > 0}
                      disabled={disabled}
                      onCheckedChange={(v) => setDay(day, v ? [["09:00", "18:00"]] : [])}
                    />
                    {t(`days.${day}`)}
                  </label>
                  <div className="flex-1 space-y-2">
                    {ranges.length === 0 && (
                      <span className="flex h-9 items-center text-sm text-muted-foreground">{t("closed")}</span>
                    )}
                    {ranges.map(([from, to], i) => {
                      const set = (next: [string, string]) =>
                        setDay(day, ranges.map((r, j) => (j === i ? next : r)))
                      return (
                        <div key={i} className="flex items-center gap-2">
                          <Input
                            type="time"
                            value={from}
                            disabled={disabled}
                            aria-label={`${t(`days.${day}`)} ${t("opens")}`}
                            onChange={(e) => set([e.target.value, to])}
                            className="w-32"
                          />
                          <span className="text-muted-foreground">–</span>
                          {/* <input type="time"> has no 24:00; midnight closing is stored as 24:00. */}
                          <Input
                            type="time"
                            value={to === "24:00" ? "00:00" : to}
                            disabled={disabled}
                            aria-label={`${t(`days.${day}`)} ${t("closes")}`}
                            onChange={(e) => set([from, e.target.value === "00:00" ? "24:00" : e.target.value])}
                            className="w-32"
                          />
                          {ranges.length > 1 && (
                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={disabled}
                              aria-label={t("removeRange")}
                              onClick={() => setDay(day, ranges.filter((_, j) => j !== i))}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {ranges.length > 0 && !disabled && (
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        title={t("addRange")}
                        aria-label={t("addRange")}
                        disabled={ranges.length >= 4}
                        onClick={() => setDay(day, [...ranges, ["", ""]])}
                      >
                        <Plus className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        title={t("copyToOpen")}
                        aria-label={t("copyToOpen")}
                        onClick={() => {
                          const next: WorkingHours = {}
                          for (const d of DAYS) next[d] = hours[d]?.length ? ranges : []
                          onChange({ working_hours: next })
                        }}
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}
