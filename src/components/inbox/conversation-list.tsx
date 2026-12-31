"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CHAT_PAGE_SIZE,
  fetchChatPage,
  MAX_REFRESH,
  visibleChats,
  type ChatCursor,
  type ChatFilters,
} from "@/lib/inbox/chat-list";
import { cn } from "@/lib/utils";
import { contactName } from "@/lib/contacts/display";
import type { Conversation, ConversationChannel, ConversationStatus, Tag } from "@/types";
import { ChannelBadge, ChannelGlyph, CHANNEL_LABEL } from "./channel-icon";
import { Search, ChevronDown, X } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  /**
   * A page arrived. `append` adds it below the loaded chats, otherwise it
   * replaces them. `requestedAt` is when it was asked for (`Date.now()`).
   */
  onConversationsLoaded: (
    conversations: Conversation[],
    page: { append: boolean; requestedAt: number },
  ) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-warning",
  closed: "bg-muted-foreground",
};



type InboxFilter = ChatFilters["status"];

/** Wait for a pause in typing before searching. */
const SEARCH_DELAY_MS = 300;

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  
  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);
  // The inbox opens on WhatsApp; other channels are a pick away.
  const [channelFilter, setChannelFilter] = useState<ConversationChannel | "all">("whatsapp");

  const requested = useMemo<ChatFilters>(
    () => ({
      status: filter,
      channel: channelFilter,
      tagIds: selectedTagIds,
      company: selectedCompany,
      search: debouncedSearch,
    }),
    [filter, channelFilter, selectedTagIds, selectedCompany, debouncedSearch],
  );
  // The filters and position of what is loaded. `next` is null at the end.
  const [loaded, setLoaded] = useState<{ filters: ChatFilters; next: ChatCursor | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retries, setRetries] = useState(0);
  // Whether the list on screen is the answer to the filters on screen.
  const settled = loaded?.filters === requested && search.trim() === debouncedSearch;

  // Latest callback in a ref: it changes with the URL, which must not refetch.
  // Mutation lives in an effect (not render) per React 19's refs rule.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  // How much is loaded, and for which filters; a refresh loads as much again.
  const windowRef = useRef<{ filters: ChatFilters; size: number } | null>(null);
  // Changes whenever the first page is reloaded: a "next page" that was still
  // on its way then no longer fits below it.
  const generationRef = useRef(0);
  const loadingMoreRef = useRef<ChatCursor | null>(null);

  useEffect(() => {
    let cancelled = false;
    const requestedAt = Date.now();
    const size = windowRef.current?.filters === requested ? windowRef.current.size : 0;
    const limit = Math.min(MAX_REFRESH, Math.max(CHAT_PAGE_SIZE, size));
    generationRef.current++;

    fetchChatPage(createClient(), requested, { limit }).then(
      ({ chats, next }) => {
        if (cancelled) return;
        generationRef.current++;
        windowRef.current = { filters: requested, size: chats.length };
        onConversationsLoadedRef.current(chats, { append: false, requestedAt });
        setLoaded({ filters: requested, next });
        setFailed(false);
      },
      (error: Error) => {
        if (cancelled) return;
        console.error("Failed to fetch conversations:", error.message);
        setFailed(true);
      },
    );

    return () => {
      cancelled = true;
    };
    // `resyncToken` lets the parent force a refetch when the realtime channel
    // reconnects or the tab regains focus — catches up on any events sent
    // while the WS was disconnected or throttled.
  }, [requested, resyncToken, retries]);

  const next = settled && !failed ? loaded.next : null;
  const loadMore = useCallback(async () => {
    if (!next || loadingMoreRef.current === next) return;
    loadingMoreRef.current = next;
    const generation = generationRef.current;
    const requestedAt = Date.now();
    try {
      const page = await fetchChatPage(createClient(), requested, { after: next });
      if (generation !== generationRef.current) return;
      if (windowRef.current) windowRef.current.size += page.chats.length;
      onConversationsLoadedRef.current(page.chats, { append: true, requestedAt });
      setLoaded({ filters: requested, next: page.next });
    } catch (error) {
      if (generation !== generationRef.current) return;
      console.error("Failed to fetch more conversations:", error);
      setFailed(true);
    }
  }, [next, requested]);

  // Load the next page when the end of the list comes into view. Runs again
  // for each page, so a page that doesn't fill the screen is followed by more.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!next || !endRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore();
    });
    observer.observe(endRef.current);
    return () => observer.disconnect();
  }, [next, loadMore]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Options for the company and channel pickers, from all chats rather than
  // the loaded ones. The channel picker only shows once a channel
  // besides WhatsApp (Instagram / Messenger) is in play.
  const [companies, setCompanies] = useState<string[]>([]);
  const [channels, setChannels] = useState<ConversationChannel[]>([]);
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const has = async (channel: ConversationChannel) => {
        const { data } = await supabase.from("conversations").select("id").eq("channel", channel).limit(1);
        return data?.length ? [channel] : [];
      };
      const [{ data }, ...present] = await Promise.all([
        supabase
          .from("contacts")
          .select("company, conversations!inner(id)")
          .not("company", "is", null)
          .neq("company", "")
          .order("company"),
        has("whatsapp"),
        has("instagram"),
        has("messenger"),
      ]);
      if (cancelled) return;
      const names = new Set((data ?? []).map((c) => c.company as string).filter((c) => c.trim()));
      setCompanies([...names].sort((a, b) => a.localeCompare(b)));
      setChannels(present.flat());
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  // Loaded chats are filtered here at once, while the database looks further.
  const filtered = useMemo(
    () => visibleChats(conversations, { ...requested, search }, loaded?.next ?? null),
    [conversations, requested, search, loaded],
  );

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? t("filterAll")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {channels.some((ch) => ch !== "whatsapp") && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  channelFilter !== "all"
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {channelFilter === "all" ? t("channel") : CHANNEL_LABEL[channelFilter]}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="border-border bg-popover">
                <DropdownMenuItem
                  onClick={() => setChannelFilter("all")}
                  className={cn(
                    "text-sm",
                    channelFilter === "all" ? "text-primary" : "text-popover-foreground"
                  )}
                >
                  {t("channelAll")}
                </DropdownMenuItem>
                {channels.map((ch) => (
                  <DropdownMenuItem
                    key={ch}
                    onClick={() => setChannelFilter(ch)}
                    className={cn(
                      "text-sm",
                      channelFilter === ch ? "text-primary" : "text-popover-foreground"
                    )}
                  >
                    <ChannelGlyph channel={ch} className="mr-2 h-4 w-4" />
                    {CHANNEL_LABEL[ch]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                t={t}
              />
            ))}
            {failed ? (
              <div className="px-4 py-6 text-center">
                <p className="text-sm text-muted-foreground">{t("loadFailed")}</p>
                <button
                  onClick={() => {
                    setFailed(false);
                    setRetries((n) => n + 1);
                  }}
                  className="mt-1 text-sm font-medium text-primary hover:underline"
                >
                  {t("tryAgain")}
                </button>
              </div>
            ) : !settled || next ? (
              <div
                ref={endRef}
                role="status"
                aria-label={t("loading")}
                className={cn("flex items-center justify-center", filtered.length > 0 ? "py-4" : "py-12")}
              >
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="px-4 py-12 text-center text-sm text-muted-foreground">{t("noConversations")}</p>
            ) : null}
          </div>
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  t,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName =
    contactName(contact) ||
    t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : "";

  return (
    <button
      onClick={handleClick}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "bg-primary-soft shadow-[inset_2px_0_0_var(--primary)] hover:bg-primary-soft"
      )}
    >
      {/* Avatar */}
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
        {conversation.channel && conversation.channel !== "whatsapp" && (
          <ChannelBadge
            channel={conversation.channel}
            className="absolute -bottom-0.5 -right-0.5"
          />
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-unread px-1 text-[10px] font-bold text-unread-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
      </div>
    </button>
  );
}
