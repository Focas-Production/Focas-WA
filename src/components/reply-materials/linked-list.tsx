"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowRight, ListOrdered, Loader2, FileText, ShoppingBag, UserPen, Workflow } from "lucide-react"
import { useTranslations } from "next-intl"

import { Button, buttonVariants } from "@/components/ui/button"
import { Pagination } from "@/components/ui/pagination"
import { usePagedList } from "@/hooks/use-pagination"
import { createClient } from "@/lib/supabase/client"
import { cn } from "@/lib/utils"

/** Things replies can use that have a page of their own. */
export const LINKED = {
  chatbots: { icon: Workflow, table: "flows", select: "id, name, detail:status", manage: "/flows", open: (id: string) => `/flows/${id}` },
  sequences: { icon: ListOrdered, table: "sequences", select: "id, name", manage: "/sequences", open: (id: string) => `/sequences/${id}` },
  attributes: { icon: UserPen, table: "custom_fields", select: "id, name:field_name", manage: "/settings?tab=fields", open: null },
  templates: { icon: FileText, table: "message_templates", select: "id, name, detail:body_text", manage: "/settings?tab=templates", open: null },
  catalog: { icon: ShoppingBag, table: "catalog_products", select: "id, name, detail:retailer_id", manage: "/settings?tab=products", open: null },
} as const
export type LinkedKind = keyof typeof LINKED
export const LINKED_KINDS = Object.keys(LINKED) as LinkedKind[]

interface Item {
  id: string
  name: string | null
  detail?: string | null
}

export function LinkedList({ kind, query }: { kind: LinkedKind; query: string }) {
  const t = useTranslations("ReplyMaterial")
  const [items, setItems] = useState<Item[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const source = LINKED[kind]

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const { data, error } = await createClient().from(source.table).select(source.select).limit(1000)
      if (cancelled) return
      setFailed(!!error)
      if (!error) setItems(data as unknown as Item[])
    })()
    return () => {
      cancelled = true
    }
  }, [source, attempt])

  const q = query.trim().toLowerCase()
  const label = (i: Item) => i.name || i.detail || i.id
  const matching = (items ?? [])
    .filter((i) => !q || `${i.name ?? ""} ${i.detail ?? ""}`.toLowerCase().includes(q))
    .sort((a, b) => label(a).localeCompare(label(b)))
  const { shown, pager } = usePagedList("reply-materials", matching, query)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t(`linkedHints.${kind}`)}</p>
        <Link href={source.manage} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
          {t(`manage.${kind}`)}
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
      {failed ? (
        <div className="flex h-56 flex-col items-center justify-center gap-3">
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t("retry")}
          </Button>
        </div>
      ) : !items ? (
        <Loader2 className="mx-auto my-20 h-6 w-6 animate-spin text-primary" />
      ) : shown.length === 0 ? (
        <p className="flex h-56 items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-4 text-center text-sm text-muted-foreground">
          {q ? t("noResults") : t("empty")}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((i) => (
            <li key={i.id} className="min-w-0 rounded-xl border border-border bg-card p-4">
              {source.open ? (
                <Link href={source.open(i.id)} className="block truncate text-sm font-semibold hover:underline">
                  {label(i)}
                </Link>
              ) : (
                <p className="truncate text-sm font-semibold">{label(i)}</p>
              )}
              {i.name && i.detail && (
                <p className="mt-1 line-clamp-3 break-words text-sm text-muted-foreground">
                  {kind === "chatbots" ? t(i.detail === "active" ? "active" : "inactive") : i.detail}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pagination {...pager} />
    </div>
  )
}
