"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { GripVertical, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

export interface ReorderItem {
  id: string
  name: string
  is_active: boolean
}

/** Drag rules into the order they should run in. */
export function ReorderDialog({
  items,
  onClose,
  onSave,
}: {
  items: ReorderItem[]
  onClose: () => void
  /** Resolves to true when saved. */
  onSave: (ids: string[]) => Promise<boolean>
}) {
  const t = useTranslations("Automations.list")
  const [order, setOrder] = useState(items)
  const [saving, setSaving] = useState(false)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  async function save() {
    setSaving(true)
    const ok = await onSave(order.map((i) => i.id))
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("reorderTitle")}</DialogTitle>
          <DialogDescription>{t("reorderDesc")}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return
              setOrder((prev) =>
                arrayMove(
                  prev,
                  prev.findIndex((i) => i.id === active.id),
                  prev.findIndex((i) => i.id === over.id),
                ),
              )
            }}
          >
            <SortableContext items={order} strategy={verticalListSortingStrategy}>
              <ol className="space-y-2">
                {order.map((item, i) => (
                  <Row key={item.id} item={item} position={i + 1} />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("saveOrder")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Row({ item, position }: { item: ReorderItem; position: number }) {
  const t = useTranslations("Automations.list")
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
  })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "flex items-center gap-2 rounded-lg border border-border bg-card p-2",
        isDragging && "relative z-10 border-primary shadow-lg",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={t("dragHandle", { name: item.name })}
        className="flex h-9 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="w-6 text-right text-xs tabular-nums text-muted-foreground">{position}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{item.name}</span>
      {!item.is_active && <span className="pr-2 text-xs text-muted-foreground">{t("off")}</span>}
    </li>
  )
}
