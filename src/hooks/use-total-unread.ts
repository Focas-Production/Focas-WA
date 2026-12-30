"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Conversation } from "@/types";

/** At most one count per this long, however many chats change. */
const RECOUNT_MS = 3_000;

/**
 * Number of chats with an unread message. Used by the sidebar to surface a
 * green dot on the Inbox nav entry when the user is elsewhere in the app.
 *
 * The database counts: loading the chats to count them here costs more and
 * stops at the API's 1,000 rows. RLS scopes it to the user's account.
 *
 * Lives on its own realtime channel (distinct from the inbox page's
 * "inbox-realtime") so both can coexist without sharing state.
 */
export function useTotalUnread(): number {
  const [total, setTotal] = useState(0);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const count = async () => {
      timer = undefined;
      const { count: unread, error } = await supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .gt("unread_count", 0);
      if (!cancelled && !error) setTotal(unread ?? 0);
    };
    void count();

    const channel = supabase
      .channel("total-unread-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        (payload) => {
          // Show the dot at once; the exact number follows.
          if (((payload.new as Partial<Conversation>).unread_count ?? 0) > 0) {
            setTotal((n) => Math.max(n, 1));
          }
          timer ??= setTimeout(count, RECOUNT_MS);
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, []);

  return total;
}
