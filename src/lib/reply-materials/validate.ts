import type { ReplyMaterialKind } from '@/types'

export const MATERIAL_KINDS = ['text', 'document', 'image', 'video', 'sticker'] as const

export const MATERIAL_NAME_MAX = 120
/** Meta's limits: 4096 for a text body, 1024 for a media caption. */
export const MATERIAL_TEXT_MAX = 4096
export const MATERIAL_CAPTION_MAX = 1024

/** What the file picker offers, and what each upload may weigh. */
export const MATERIAL_FILES: Record<
  Exclude<ReplyMaterialKind, 'text'>,
  { accept: string; maxBytes: number }
> = {
  image: { accept: 'image/jpeg,image/png', maxBytes: 5 * 1024 * 1024 },
  video: { accept: 'video/mp4,video/3gpp', maxBytes: 16 * 1024 * 1024 },
  // Meta allows 500 KB for an animated sticker, only 100 KB for a static one.
  sticker: { accept: 'image/webp', maxBytes: 500 * 1024 },
  document: {
    accept: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt',
    maxBytes: 16 * 1024 * 1024,
  },
}

export interface MaterialInput {
  name: string
  kind: ReplyMaterialKind
  content_text: string | null
  media_url: string | null
  filename: string | null
}

type Result = { ok: true; value: MaterialInput } | { ok: false; error: string }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** Normalise and check a create / update body. */
export function parseMaterial(body: unknown): Result {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = str(b.name)
  if (!name) return { ok: false, error: 'Give the material a name.' }
  if (name.length > MATERIAL_NAME_MAX) {
    return { ok: false, error: `Name must be ${MATERIAL_NAME_MAX} characters or fewer.` }
  }
  const kind = b.kind as ReplyMaterialKind
  if (!(MATERIAL_KINDS as readonly unknown[]).includes(kind)) {
    return { ok: false, error: 'Unknown material type.' }
  }
  const text = str(b.content_text)

  if (kind === 'text') {
    if (!text) return { ok: false, error: 'Write the message.' }
    if (text.length > MATERIAL_TEXT_MAX) {
      return { ok: false, error: `Message must be ${MATERIAL_TEXT_MAX} characters or fewer.` }
    }
    return { ok: true, value: { name, kind, content_text: text, media_url: null, filename: null } }
  }

  const url = str(b.media_url)
  if (!url) return { ok: false, error: 'Upload a file.' }
  // Meta downloads the file itself and accepts https only.
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
    return { ok: false, error: 'The file link must start with https://.' }
  }
  if (text.length > MATERIAL_CAPTION_MAX) {
    return { ok: false, error: `Caption must be ${MATERIAL_CAPTION_MAX} characters or fewer.` }
  }
  return {
    ok: true,
    value: {
      name,
      kind,
      content_text: kind === 'sticker' ? null : text || null,
      media_url: url,
      filename: kind === 'document' ? str(b.filename).slice(0, 240) || null : null,
    },
  }
}
