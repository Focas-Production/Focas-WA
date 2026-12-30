import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Conversation } from "@/types";
import {
  fetchChatPage,
  fetchChatsById,
  matchesChatFilters,
  mergeChats,
  visibleChats,
  type ChatFilters,
} from "./chat-list";

const ALL: ChatFilters = { status: "all", channel: "all", tagIds: [], company: null, search: "" };
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const chat = (id: string, minute: number | null, over: Record<string, unknown> = {}) =>
  ({
    id,
    status: "open",
    unread_count: 0,
    last_message_at: minute === null ? null : at(minute),
    contact: { name: id, phone: "" },
    ...over,
  }) as unknown as Conversation;
const ids = (chats: Conversation[]) => chats.map((c) => c.id);

/** Records the query and answers with `rows`. */
function recorder(rows: unknown[] = [], error: { message: string } | null = null) {
  const calls: unknown[][] = [];
  const query: unknown = new Proxy({}, {
    get: (_t, name: string) =>
      name === "then"
        ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(ok)
        : (...args: unknown[]) => (calls.push([name, ...args]), query),
  });
  return { calls, db: query as SupabaseClient, or: () => calls.filter((c) => c[0] === "or").map((c) => c[1]) };
}

describe("fetchChatPage", () => {
  it("asks for 50 chats, newest first, and says where the next page starts", async () => {
    const r = recorder(Array.from({ length: 51 }, (_, i) => chat(`c${i}`, 100 - i)));
    const page = await fetchChatPage(r.db, ALL);
    expect(r.calls).toContainEqual(["limit", 51]);
    expect(r.calls).toContainEqual(["order", "last_message_at", { ascending: false, nullsFirst: false }]);
    expect(r.or()).toEqual([]);
    expect(page.next).toEqual({ at: at(51), id: "c49" });
    expect(page.chats).toHaveLength(50);
  });
  it("knows the end, and passes on errors", async () => {
    const exactly50 = Array.from({ length: 50 }, (_, i) => chat(`c${i}`, 100 - i));
    expect((await fetchChatPage(recorder(exactly50).db, ALL)).next).toBeNull();
    expect((await fetchChatPage(recorder().db, ALL)).next).toBeNull();
    await expect(fetchChatPage(recorder([], { message: "down" }).db, ALL)).rejects.toThrow("down");
  });
  it("continues after a chat, also among chats with the same or no time", async () => {
    let r = recorder();
    await fetchChatPage(r.db, ALL, { after: { at: "T", id: "x" } });
    expect(r.or()).toEqual(['last_message_at.lt."T",and(last_message_at.eq."T",id.lt.x),last_message_at.is.null']);
    r = recorder();
    await fetchChatPage(r.db, ALL, { after: { at: null, id: "x" } });
    expect(r.or()).toEqual(["and(last_message_at.is.null,id.lt.x)"]);
  });
  it("filters in the database and leaves its helper columns out of the result", async () => {
    const r = recorder([chat("a", 1, { found: { id: "1" }, narrowed: { id: "1" } })]);
    const { chats } = await fetchChatPage(r.db, { status: "unread", channel: "instagram", tagIds: ["t"], company: "ACME", search: "x" });
    expect(r.calls).toEqual(expect.arrayContaining([
      ["gt", "unread_count", 0],
      ["eq", "channel", "instagram"],
      ["in", "narrowed.contact_tags.tag_id", ["t"]],
      ["eq", "narrowed.company", "ACME"],
    ]));
    expect(chats[0]).not.toHaveProperty("found");
    expect(chats[0]).not.toHaveProperty("narrowed");
  });
  it("treats special characters in a search as plain text", async () => {
    const r = recorder();
    await fetchChatPage(r.db, { ...ALL, search: ' 50%_",)(\\ ' });
    expect(r.or()[1]).toBe('last_message_text.ilike."%50\\\\%\\\\_\\",)(\\\\\\\\%",found.not.is.null');
  });
  it("finds a phone number however it is typed", async () => {
    const r = recorder();
    await fetchChatPage(r.db, { ...ALL, search: "+91 98000-00000" });
    expect(r.or()[0]).toContain('phone_normalized.ilike."%919800000000%"');
    const text = recorder();
    await fetchChatPage(text.db, { ...ALL, search: "room 1234" });
    expect(text.or()[0]).not.toContain("phone_normalized");
  });
});

it("fetchChatsById splits long lists", async () => {
  const r = recorder();
  await fetchChatsById(r.db, Array.from({ length: 250 }, (_, i) => String(i)));
  expect(r.calls.filter((c) => c[0] === "in").map((c) => (c[2] as string[]).length)).toEqual([100, 100, 50]);
});

describe("matchesChatFilters", () => {
  const c = chat("a", 1, {
    unread_count: 2, channel: "instagram", last_message_text: "Hello There",
    contact: { name: "Asha", phone: "+91 98000 00000", wa_username: "asha.r", company: "ACME ", tags: [{ id: "t" }] },
  });
  it.each<[Partial<ChatFilters>, boolean]>([
    [{}, true], [{ status: "unread" }, true], [{ status: "closed" }, false],
    [{ channel: "instagram" }, true], [{ channel: "whatsapp" }, false],
    [{ tagIds: ["x", "t"] }, true], [{ tagIds: ["x"] }, false], [{ company: "ACME " }, true], [{ company: "B" }, false],
    [{ search: " ASHA " }, true], [{ search: "asha.r" }, true], [{ search: "hello there" }, true],
    [{ search: "9800000000" }, true], [{ search: "nobody" }, false], [{ search: "asha", status: "closed" }, false],
  ])("%j → %s", (filters, expected) => {
    expect(matchesChatFilters(c, { ...ALL, ...filters })).toBe(expected);
  });
  it("copes with a chat that has no contact yet", () => {
    expect(matchesChatFilters(chat("a", 1, { contact: undefined }), { ...ALL, search: "123" })).toBe(false);
  });
});

describe("visibleChats", () => {
  it("puts the newest first and those without messages last", () => {
    expect(ids(visibleChats([chat("none", null), chat("old", 1), chat("new", 9)], ALL, null))).toEqual(["new", "old", "none"]);
  });
  it("hides chats older than what was loaded", () => {
    const chats = [chat("new", 9), chat("edge", 5), chat("old", 1), chat("none", null)];
    expect(ids(visibleChats(chats, ALL, { at: at(5), id: "edge" }))).toEqual(["new", "edge"]);
    expect(visibleChats(chats, ALL, { at: null, id: "none" })).toHaveLength(4);
  });
});

describe("mergeChats", () => {
  const no = () => false;
  it("replaces, or adds without repeating", () => {
    expect(ids(mergeChats([chat("a", 1)], [chat("b", 2)], { append: false, changedMeanwhile: no }))).toEqual(["b"]);
    const added = mergeChats([chat("a", 1), chat("b", 1)], [chat("b", 2), chat("c", 3)], { append: true, changedMeanwhile: no });
    expect(ids(added)).toEqual(["a", "b", "c"]);
    expect(added[1].last_message_at).toBe(at(2));
  });
  it("keeps what a live event changed while the page was on its way", () => {
    const current = [chat("live", 9, { unread_count: 3, contact: undefined }), chat("arrived", 8), chat("gone", 1)];
    const merged = mergeChats(current, [chat("live", 1)], { append: false, changedMeanwhile: (id) => id !== "gone" });
    expect(ids(merged)).toEqual(["live", "arrived"]);
    expect(merged[0]).toMatchObject({ unread_count: 3, contact: { name: "live" } });
  });
});
