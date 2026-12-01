"use client"

import { useState, type KeyboardEvent, type ReactNode } from "react"
import { ImageOff, X } from "lucide-react"

import { cn } from "@/lib/utils"
import type { ChannelSummary } from "@/lib/comment-automations/server"
import type { CommentAutomationPost } from "@/lib/comment-automations/types"

export type { ChannelSummary }

/** Instagram glyph — lucide dropped brand icons, so a tiny inline SVG. */
export function InstagramGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={className} aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** Facebook "f" glyph (no brand icons in lucide v1). */
export function FacebookGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M14 8h3V4h-3c-2.8 0-5 2.2-5 5v2H7v4h2v7h4v-7h3l1-4h-4V9c0-.6.4-1 1-1z" />
    </svg>
  )
}

export function ChannelBadge({ channel, className }: { channel: "instagram" | "messenger"; className?: string }) {
  return channel === "instagram" ? (
    <span className={cn("inline-flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-br from-amber-400 via-pink-500 to-purple-600 text-white", className)}>
      <InstagramGlyph className="h-3 w-3" />
    </span>
  ) : (
    <span className={cn("inline-flex h-5 w-5 items-center justify-center rounded-md bg-blue-600 text-white", className)}>
      <FacebookGlyph className="h-3 w-3" />
    </span>
  )
}

export function channelLabel(c: Pick<ChannelSummary, "channel" | "name" | "username">): string {
  if (c.channel === "instagram") return c.username ? `@${c.username}` : c.name || "Instagram"
  return c.name || "Facebook Page"
}

export function SectionCard({
  step,
  title,
  description,
  action,
  children,
  muted,
}: {
  step?: number
  title: string
  description?: string
  action?: ReactNode
  children?: ReactNode
  muted?: boolean
}) {
  return (
    <section className={cn("rounded-xl border border-border bg-card", muted && "opacity-70")}>
      <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex items-start gap-3">
          {step !== undefined && (
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              {step}
            </span>
          )}
          <div>
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action}
      </header>
      {children && <div className="space-y-4 px-5 py-4">{children}</div>}
    </section>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  disabled?: boolean
}) {
  return (
    <div role="radiogroup" className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-md px-3 py-1.5 font-medium transition-colors disabled:opacity-50",
            value === o.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Type-and-Enter chip list (keywords). Comma or Enter adds; Backspace removes. */
export function ChipInput({
  values,
  onChange,
  placeholder,
  max,
  maxLength,
  disabled,
  tone = "primary",
  ariaLabel,
}: {
  values: string[]
  onChange: (next: string[]) => void
  placeholder?: string
  max: number
  maxLength: number
  disabled?: boolean
  tone?: "primary" | "destructive"
  ariaLabel?: string
}) {
  const [draft, setDraft] = useState("")

  function commit(raw: string) {
    const parts = raw
      .split(",")
      .map((p) => p.trim().slice(0, maxLength))
      .filter(Boolean)
    if (!parts.length) return
    const seen = new Set(values.map((v) => v.toLowerCase()))
    const next = [...values]
    for (const p of parts) {
      if (next.length >= max) break
      if (seen.has(p.toLowerCase())) continue
      seen.add(p.toLowerCase())
      next.push(p)
    }
    onChange(next)
    setDraft("")
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault()
      commit(draft)
    } else if (e.key === "Backspace" && !draft && values.length) {
      onChange(values.slice(0, -1))
    }
  }

  return (
    <div
      className={cn(
        "flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-lg border border-input bg-transparent px-2 py-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
        disabled && "opacity-50",
      )}
    >
      {values.map((v) => (
        <span
          key={v}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium",
            tone === "primary"
              ? "border-primary/30 bg-primary/10 text-primary"
              : "border-destructive/30 bg-destructive/10 text-destructive",
          )}
        >
          {v}
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange(values.filter((x) => x !== v))}
              className="rounded hover:bg-foreground/10"
              aria-label={`Remove ${v}`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
      <input
        value={draft}
        disabled={disabled || values.length >= max}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => commit(draft)}
        placeholder={values.length >= max ? "" : placeholder}
        aria-label={ariaLabel}
        className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  )
}

export function PostThumb({ post, className }: { post: Pick<CommentAutomationPost, "thumbnail_url" | "caption">; className?: string }) {
  const [broken, setBroken] = useState(false)
  if (!post.thumbnail_url || broken) {
    return (
      <div className={cn("flex items-center justify-center bg-muted text-muted-foreground", className)}>
        <ImageOff className="h-4 w-4" />
      </div>
    )
  }
  return (
    // Meta CDN URLs: arbitrary hosts and they expire, so no next/image.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={post.thumbnail_url}
      alt={post.caption?.slice(0, 80) ?? ""}
      className={cn("object-cover", className)}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  )
}

export function StatTile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card px-4 py-3">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

export function percent(part: number, whole: number): string {
  if (!whole) return "—"
  return `${Math.round((part / whole) * 100)}%`
}
