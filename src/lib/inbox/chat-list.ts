import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversation,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import type { Conversation, ConversationChannel, ConversationStatus } from "@/types";

/**
 * The Inbox list, a page at a time. The database filters and searches all
 * chats; `matchesChatFilters` applies the same rules to the loaded ones, so
 * the list also follows live changes. Keep the two in step.
 */

export const CHAT_PAGE_SIZE = 50;
/** A refresh reloads what was scrolled to, up to this many chats. */
export const MAX_REFRESH = 500;

export interface ChatFilters {
  status: ConversationStatus | "all" | "unread";
  channel: ConversationChannel | "all";
  /** A chat matches when its contact has any of these. */
  tagIds: string[];
  company: string | null;
  search: string;
}

/** The last chat of a page. Unlike an offset it holds when chats move up. */
export interface ChatCursor {
  at: string | null;
  id: string;
}

/** Digits to look for when the search is a phone number, however it is spaced. */
function phoneDigits(search: string): string | null {
  const digits = search.replace(/\D/g, "");
  return digits.length >= 3 && /^[\d\s+().-]+$/.test(search) ? digits : null;
}

/** "contains this text", quoted for a PostgREST `or` filter. */
function contains(text: string): string {
  // PostgREST always reads * as a wildcard, so let it match any one character.
  const pattern = text.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");
  return `ilike."%${pattern.replace(/[\\"]/g, "\\$&")}%"`;
}

export async function fetchChatPage(
  db: SupabaseClient,
  filters: ChatFilters,
  { after, limit = CHAT_PAGE_SIZE }: { after?: ChatCursor | null; limit?: number } = {},
): Promise<{ chats: Conversation[]; next: ChatCursor | null }> {
  const search = filters.search.trim();
  const byContact = filters.tagIds.length > 0 || filters.company !== null;

  // The contact is joined again under other names to filter by it: a filter on
  // `contact` itself would also hide its other tags.
  let columns: string = CONVERSATION_SELECT;
  if (byContact) {
    columns += `, narrowed:contacts!inner(id${filters.tagIds.length > 0 ? ", contact_tags!inner(tag_id)" : ""})`;
  }
  if (search) columns += ", found:contacts(id)";

  let query = db.from("conversations").select(columns);
  if (filters.status === "unread") query = query.gt("unread_count", 0);
  else if (filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.channel !== "all") query = query.eq("channel", filters.channel);
  if (filters.tagIds.length > 0) query = query.in("narrowed.contact_tags.tag_id", filters.tagIds);
  if (filters.company !== null) query = query.eq("narrowed.company", filters.company);
  if (search) {
    const text = contains(search);
    const digits = phoneDigits(search);
    const columnsToSearch = ["name", "phone", "instagram_username", "wa_username"].map((c) => `${c}.${text}`);
    if (digits) columnsToSearch.push(`phone_normalized.${contains(digits)}`);
    query = query
      .or(columnsToSearch.join(","), { referencedTable: "found" })
      .or(`last_message_text.${text},found.not.is.null`);
  }
  if (after) {
    query = query.or(
      after.at === null
        ? `and(last_message_at.is.null,id.lt.${after.id})`
        : `last_message_at.lt."${after.at}",and(last_message_at.eq."${after.at}",id.lt.${after.id}),last_message_at.is.null`,
    );
  }

  const { data, error } = await query
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    // One more than wanted tells whether there is a next page.
    .limit(limit + 1);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as unknown as (Conversation & { narrowed?: unknown; found?: unknown })[];
  const last = rows.length > limit ? rows[limit - 1] : null;
  return {
    chats: rows.slice(0, limit).map((row) => {
      const chat = { ...row };
      delete chat.narrowed;
      delete chat.found;
      return normalizeConversation(chat);
    }),
    next: last && { at: last.last_message_at ?? null, id: last.id },
  };
}

export async function fetchChatsById(db: SupabaseClient, ids: string[]): Promise<Conversation[]> {
  const chats: Conversation[] = [];
  // In parts: the ids travel in the URL.
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db
      .from("conversations")
      .select(CONVERSATION_SELECT)
      .in("id", ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    chats.push(...normalizeConversations(data ?? []));
  }
  return chats;
}

/** The rules of `fetchChatPage`, for a chat that is already loaded. */
export function matchesChatFilters(chat: Conversation, filters: ChatFilters): boolean {
  if (filters.status === "unread") {
    if (!(chat.unread_count > 0)) return false;
  } else if (filters.status !== "all" && chat.status !== filters.status) return false;
  if (filters.channel !== "all" && (chat.channel ?? "whatsapp") !== filters.channel) return false;
  if (!matchesContactFilters(chat, { tagIds: filters.tagIds, company: null })) return false;
  // Exactly as saved, like the database compares it.
  if (filters.company !== null && chat.contact?.company !== filters.company) return false;

  const search = filters.search.trim().toLowerCase();
  if (!search) return true;
  const { name, phone, instagram_username, wa_username } = chat.contact ?? {};
  if ([name, phone, instagram_username, wa_username, chat.last_message_text].some((v) => v?.toLowerCase().includes(search))) {
    return true;
  }
  const digits = phoneDigits(search);
  return digits !== null && (phone ?? "").replace(/\D/g, "").includes(digits);
}

const time = (at: string | null | undefined) => (at ? Date.parse(at) : -Infinity);

/** What the list shows: matching chats, newest first, as far as was loaded. */
export function visibleChats(
  chats: Conversation[],
  filters: ChatFilters,
  next: ChatCursor | null,
): Conversation[] {
  // An older chat can arrive by itself (a colleague closed it). Showing it
  // would hide that the chats before it are not loaded yet.
  const from = next ? time(next.at) : -Infinity;
  return chats
    .filter((c) => time(c.last_message_at) >= from && matchesChatFilters(c, filters))
    .sort((a, b) => time(b.last_message_at) - time(a.last_message_at) || (a.id < b.id ? 1 : -1));
}

/**
 * Bring loaded chats into the list. `changedMeanwhile` names chats a live
 * event changed after the request was sent: those keep what they have.
 */
export function mergeChats(
  current: Conversation[],
  loaded: Conversation[],
  { append, changedMeanwhile }: { append: boolean; changedMeanwhile: (id: string) => boolean },
): Conversation[] {
  const merged = new Map(
    current.filter((c) => append || changedMeanwhile(c.id)).map((c) => [c.id, c]),
  );
  for (const chat of loaded) {
    const known = merged.get(chat.id);
    merged.set(
      chat.id,
      // Live events never carry the contact.
      known && changedMeanwhile(chat.id) ? { ...known, contact: known.contact ?? chat.contact } : chat,
    );
  }
  return [...merged.values()];
}
