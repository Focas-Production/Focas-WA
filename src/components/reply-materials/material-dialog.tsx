"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { FileText, Loader2, Upload } from "lucide-react"

import type { ReplyMaterial, ReplyMaterialKind } from "@/types"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { uploadAccountMedia } from "@/lib/storage/upload-media"
import {
  MATERIAL_CAPTION_MAX,
  MATERIAL_FILES,
  MATERIAL_KINDS,
  MATERIAL_NAME_MAX,
  MATERIAL_TEXT_MAX,
} from "@/lib/reply-materials/validate"
import { MaterialMedia, MATERIAL_ICON } from "./material-media"
import { cn } from "@/lib/utils"

/** Create or edit a reply material. Mount it only while open (or with a
 *  `key`) so each opening starts from the given values. */
export function MaterialDialog({
  material,
  initialKind = "text",
  onClose,
  onSaved,
}: {
  material?: ReplyMaterial
  initialKind?: ReplyMaterialKind
  onClose: () => void
  onSaved: (m: ReplyMaterial) => void
}) {
  const t = useTranslations("ReplyMaterial")
  const [kind, setKind] = useState<ReplyMaterialKind>(material?.kind ?? initialKind)
  const [name, setName] = useState(material?.name ?? "")
  const [text, setText] = useState(material?.content_text ?? "")
  const [media, setMedia] = useState<{ url: string; filename: string | null } | null>(
    material?.media_url ? { url: material.media_url, filename: material.filename } : null,
  )
  const [busy, setBusy] = useState<"upload" | "save" | null>(null)
  const [error, setError] = useState<string | null>(null)

  function changeKind(next: ReplyMaterialKind) {
    if (next === kind) return
    setKind(next)
    setMedia(null)
    setError(null)
  }

  async function upload(file: File) {
    if (kind === "text") return
    const { maxBytes } = MATERIAL_FILES[kind]
    if (file.size > maxBytes) {
      setError(t("tooBig", { size: maxBytes >= 1024 * 1024 ? `${maxBytes / 1024 / 1024} MB` : `${maxBytes / 1024} KB` }))
      return
    }
    setError(null)
    setBusy("upload")
    try {
      const { publicUrl } = await uploadAccountMedia("flow-media", file)
      setMedia({ url: publicUrl, filename: file.name })
      setName((n) => n || file.name.replace(/\.[^.]+$/, "").slice(0, MATERIAL_NAME_MAX))
    } catch (err) {
      setError(err instanceof Error ? err.message : t("uploadFailed"))
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setError(null)
    setBusy("save")
    try {
      const res = await fetch(
        material ? `/api/reply-materials/${material.id}` : "/api/reply-materials",
        {
          method: material ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            kind,
            content_text: text,
            media_url: media?.url,
            filename: media?.filename,
          }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body?.error ?? t("saveFailed"))
        return
      }
      onSaved(body.material as ReplyMaterial)
    } catch {
      setError(t("saveFailed"))
    } finally {
      setBusy(null)
    }
  }

  const textMax = kind === "text" ? MATERIAL_TEXT_MAX : MATERIAL_CAPTION_MAX

  return (
    <Dialog open onOpenChange={(v) => !v && busy === null && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{material ? t("editTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDesc")}</DialogDescription>
        </DialogHeader>

        {!material && (
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("type")}>
            {MATERIAL_KINDS.map((k) => {
              const Icon = MATERIAL_ICON[k]
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={k === kind}
                  disabled={busy !== null}
                  onClick={() => changeKind(k)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                    k === kind
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(`kinds.${k}`)}
                </button>
              )
            })}
          </div>
        )}

        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t("name")}</span>
          <Input
            value={name}
            maxLength={MATERIAL_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("namePlaceholder")}
          />
        </label>

        {kind !== "text" && (
          <div className="space-y-2">
            {media && (
              <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                {kind === "document" ? (
                  <p className="flex items-center gap-2 p-3 text-sm text-foreground">
                    <FileText className="h-4 w-4 shrink-0 text-primary" />
                    <span className="truncate">{media.filename ?? media.url}</span>
                  </p>
                ) : (
                  <MaterialMedia kind={kind} url={media.url} alt={name} />
                )}
              </div>
            )}
            <label
              className={cn(
                "flex cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border px-4 py-4 text-sm font-medium text-muted-foreground transition-colors focus-within:border-primary hover:border-primary hover:text-primary",
                busy && "pointer-events-none opacity-60",
              )}
            >
              {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {media ? t("replaceFile") : t("chooseFile")}
              <input
                type="file"
                accept={MATERIAL_FILES[kind].accept}
                className="sr-only"
                disabled={busy !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (file) void upload(file)
                }}
              />
            </label>
            <p className="text-[11px] text-muted-foreground">{t(`fileHints.${kind}`)}</p>
          </div>
        )}

        {kind !== "sticker" && (
          <label className="block space-y-1">
            <span className="flex justify-between text-xs font-medium text-muted-foreground">
              {kind === "text" ? t("message") : t("caption")}
              <span className="tabular-nums">
                {text.length}/{textMax}
              </span>
            </span>
            <Textarea
              value={text}
              maxLength={textMax}
              onChange={(e) => setText(e.target.value)}
              className={kind === "text" ? "min-h-32" : "min-h-16"}
            />
          </label>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
            {t("cancel")}
          </Button>
          <Button
            onClick={save}
            disabled={busy !== null || !name.trim() || (kind === "text" ? !text.trim() : !media)}
          >
            {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
