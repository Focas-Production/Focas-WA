"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { Plus } from "lucide-react"

import type { ReplyMaterial } from "@/types"
import { MATERIAL_KINDS } from "@/lib/reply-materials/validate"
import { MaterialDialog } from "./material-dialog"
import { MaterialMedia } from "./material-media"

/** Pick a library item, or add one without leaving the page. */
export function MaterialSelect({
  value,
  materials,
  onChange,
  onCreated,
  disabled,
}: {
  value: string
  materials: ReplyMaterial[]
  onChange: (id: string) => void
  onCreated: (m: ReplyMaterial) => void
  disabled?: boolean
}) {
  const t = useTranslations("ReplyMaterial")
  const [creating, setCreating] = useState(false)
  const selected = materials.find((m) => m.id === value)

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          aria-label={t("select")}
          className="w-full min-w-0 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
        >
          <option value="">{t("select")}</option>
          {MATERIAL_KINDS.map((kind) => {
            const items = materials.filter((m) => m.kind === kind)
            return items.length === 0 ? null : (
              <optgroup key={kind} label={t(`kinds.${kind}`)}>
                {items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            )
          })}
          {value && !selected && <option value={value}>{t("deleted")}</option>}
        </select>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setCreating(true)}
          className="inline-flex shrink-0 items-center justify-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/5 disabled:opacity-60"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("createNew")}
        </button>
      </div>
      {selected && (
        <div className="overflow-hidden rounded-lg border border-border bg-muted/30">
          {selected.media_url && selected.kind !== "document" && (
            <MaterialMedia kind={selected.kind} url={selected.media_url} alt={selected.name} />
          )}
          {(selected.content_text || selected.kind === "document") && (
            <p className="line-clamp-4 whitespace-pre-wrap break-words p-3 text-xs text-muted-foreground">
              {selected.kind === "document" && (
                <span className="block font-medium text-foreground">{selected.filename ?? selected.name}</span>
              )}
              {selected.content_text}
            </p>
          )}
        </div>
      )}
      {creating && (
        <MaterialDialog
          onClose={() => setCreating(false)}
          onSaved={(m) => {
            setCreating(false)
            onCreated(m)
            onChange(m.id)
          }}
        />
      )}
    </div>
  )
}
