import { FileText, ImageIcon, Sticker, Type, Video, type LucideIcon } from "lucide-react"

import type { ReplyMaterialKind } from "@/types"

export const MATERIAL_ICON: Record<ReplyMaterialKind, LucideIcon> = {
  text: Type,
  document: FileText,
  image: ImageIcon,
  video: Video,
  sticker: Sticker,
}

/** Preview of an image, sticker or video. */
export function MaterialMedia({
  kind,
  url,
  alt,
}: {
  kind: ReplyMaterialKind
  url: string
  alt: string
}) {
  if (kind === "video") {
    return <video src={url} controls preload="metadata" className="h-40 w-full bg-black object-contain" />
  }
  // Account uploads on the storage host: next/image would need every
  // self-hoster's domain in its config.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} loading="lazy" className="h-40 w-full object-contain" />
}
