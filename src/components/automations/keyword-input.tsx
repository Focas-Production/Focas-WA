"use client"

import { useState } from "react"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

/** Keywords as removable chips. Enter, a comma, or leaving the box adds
 *  what was typed; a pasted comma-separated list is split. */
export function KeywordInput({
  value,
  onChange,
  placeholder,
  removeLabel,
  className,
}: {
  value: string[]
  onChange: (next: string[]) => void
  placeholder?: string
  removeLabel: (keyword: string) => string
  className?: string
}) {
  const [draft, setDraft] = useState("")

  function add(text: string) {
    const next = [...value]
    for (const part of text.split(/[,\n]/)) {
      const word = part.trim()
      if (word && !next.some((k) => k.toLowerCase() === word.toLowerCase())) next.push(word)
    }
    if (next.length !== value.length) onChange(next)
    setDraft("")
  }

  return (
    <div
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1.5 focus-within:border-primary",
        className,
      )}
    >
      {value.map((k, i) => (
        <span
          key={k + i}
          className="inline-flex max-w-full items-center gap-1 rounded bg-primary/10 py-0.5 pl-2 pr-1 text-xs font-medium text-primary"
        >
          <span className="truncate">{k}</span>
          <button
            type="button"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
            aria-label={removeLabel(k)}
            className="rounded p-0.5 hover:bg-primary/20"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        value={draft}
        onChange={(e) => (/[,\n]/.test(e.target.value) ? add(e.target.value) : setDraft(e.target.value))}
        onBlur={() => add(draft)}
        onKeyDown={(e) => {
          // Enter also confirms an IME composition (Korean, Tamil, …).
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault()
            add(draft)
          } else if (e.key === "Backspace" && !draft && value.length > 0) {
            onChange(value.slice(0, -1))
          }
        }}
        placeholder={value.length === 0 ? placeholder : undefined}
        aria-label={placeholder}
        className="min-w-24 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
    </div>
  )
}
