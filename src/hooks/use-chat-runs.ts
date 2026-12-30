"use client";

import { useEffect, useState } from "react";
import type { ChatRun } from "@/lib/flows/chat-events";
import { createClient } from "@/lib/supabase/client";

/** A chat's newest runs; more than this in one chat is not worth showing. */
const MAX_RUNS = 100;
const NONE: ChatRun[] = [];

/** The chatbot runs of a chat, kept up to date while it is open. */
export function useChatRuns(conversationId: string | undefined, resyncToken?: number): ChatRun[] {
  const [loaded, setLoaded] = useState<{ conversationId: string; runs: ChatRun[] } | null>(null);

  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const { data, error } = await supabase
        .from("flow_runs")
        .select("id, status, started_at, ended_at, end_reason, flows(name), flow_run_events(payload)")
        .eq("conversation_id", conversationId)
        .eq("flow_run_events.event_type", "started")
        .order("started_at", { ascending: false })
        .limit(MAX_RUNS);
      if (cancelled) return;
      if (error) console.error("Failed to fetch chatbot runs:", error);
      else setLoaded({ conversationId, runs: data as unknown as ChatRun[] });
    };
    void load();
    const channel = supabase
      .channel(`chat-runs:${conversationId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "flow_runs", filter: `conversation_id=eq.${conversationId}` },
        () => {
          // A run changes with every step, and who started it is written just
          // after the run itself: wait for the burst to be over.
          clearTimeout(timer);
          timer = setTimeout(load, 600);
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, resyncToken]);

  return loaded && loaded.conversationId === conversationId ? loaded.runs : NONE;
}
