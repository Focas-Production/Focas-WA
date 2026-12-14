// What AI triage sees for one inbound WhatsApp message.
//
// Files / photos / voice notes without a caption carry no words from
// the student (a document's filename is NOT something they wrote), so
// they're flagged `mediaOnly` and never sent to the AI — dispatch files
// them as a plain low "attachment" ticket instead, with no alert.

const MEDIA_TYPES = new Set(['image', 'video', 'document', 'audio', 'sticker'])

interface InboundLike {
  type?: string
  image?: { caption?: string }
  video?: { caption?: string }
  document?: { caption?: string; filename?: string }
}

export interface TriageInput {
  /** Text shown to the AI / stored as the ticket's latest message. */
  latestText: string
  /** True when the student sent no words (file/photo/voice without caption). */
  mediaOnly: boolean
}

export function triageInputFor(message: InboundLike, inboundText: string): TriageInput {
  const type = message.type || 'message'

  if (!MEDIA_TYPES.has(type)) {
    const text = inboundText.trim()
    return text ? { latestText: text, mediaOnly: false } : { latestText: `[${type}]`, mediaOnly: true }
  }

  const caption =
    type === 'image' ? message.image?.caption
    : type === 'video' ? message.video?.caption
    : type === 'document' ? message.document?.caption
    : undefined
  if (caption && caption.trim()) {
    return { latestText: `[${type}] ${caption.trim()}`, mediaOnly: false }
  }

  const filename = type === 'document' ? message.document?.filename?.trim() : ''
  return {
    latestText: filename ? `[document: ${filename}]` : `[${type}]`,
    mediaOnly: true,
  }
}

const MEDIA_LABEL: Record<string, string> = {
  image: 'a photo',
  video: 'a video',
  document: 'a document',
  audio: 'a voice message',
  sticker: 'a sticker',
}

/** Real files (document / photo / video / voice note) open a LOW ticket
 *  so staff see them. Stickers, shared locations, contact cards etc. are
 *  treated like an emoji — recorded on an open ticket, never open one. */
export function mediaOpensTicket(latestText: string): boolean {
  return /^\[(document(: .+)?|image|video|audio)\]$/.test(latestText)
}

/** Plain summary for a media-only message, e.g.
 *  "Student sent a document (fees.pdf) without any message." */
export function mediaOnlySummary(latestText: string): string {
  const doc = latestText.match(/^\[document: (.+)\]$/)
  if (doc) return `Student sent a document (${doc[1]}) without any message.`
  const type = latestText.match(/^\[(\w+)\]$/)?.[1] ?? ''
  return `Student sent ${MEDIA_LABEL[type] ?? 'an attachment'} without any message.`
}
