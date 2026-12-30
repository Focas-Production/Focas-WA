/** Starting a chatbot by hand: from the Inbox or through the public API. */

import { UUID } from "@/lib/forms/store";
import { REPLY_WINDOW_MINUTES } from "@/lib/sequences/validate";
import { supabaseAdmin } from "./admin-client";
import type { StartedBy } from "./chat-events";
import { startFlowForContact } from "./engine";

export type TriggerErrorCode =
  | "chatbot_not_found"
  | "chatbot_not_active"
  | "conversation_not_found"
  | "session_expired"
  | "chatbot_running"
  | "chatbot_failed"
  | "internal";

export class TriggerError extends Error {
  constructor(
    readonly code: TriggerErrorCode,
    message: string,
    readonly status: number,
    /** Name of the chatbot in the way, for `chatbot_running`. */
    readonly running?: string,
  ) {
    super(message);
  }
}

export interface TriggerArgs {
  accountId: string;
  flowId: string;
  conversationId: string;
  /** Stop the chatbot this contact is in instead of refusing. */
  replaceRunning?: boolean;
  /** Shown in the chat: the person or the API key. */
  startedBy: { source: "inbox" | "api"; id: string };
}

/**
 * Throws `TriggerError` unless the chatbot really started: a first message
 * WhatsApp refuses counts as a failure, not as a start.
 */
export async function triggerChatbot(args: TriggerArgs): Promise<{ runId: string }> {
  const db = supabaseAdmin();
  const { accountId, flowId, conversationId } = args;
  const must = <T>({ data, error }: { data: T; error: { message: string } | null }): T => {
    if (error) {
      console.error("[flows] trigger lookup failed:", error.message);
      throw new TriggerError("internal", "The chatbot could not be started. Try again.", 500);
    }
    return data;
  };

  const flow = UUID.test(flowId)
    ? must(await db.from("flows").select("id, name, status").eq("id", flowId).eq("account_id", accountId).maybeSingle())
    : null;
  if (!flow) throw new TriggerError("chatbot_not_found", "Chatbot not found.", 404);
  if (flow.status !== "active") {
    throw new TriggerError("chatbot_not_active", `The chatbot "${flow.name}" is not active.`, 409);
  }

  const conversation = UUID.test(conversationId)
    ? must(
        await db.from("conversations").select("id, contact_id").eq("id", conversationId).eq("account_id", accountId).maybeSingle(),
      )
    : null;
  if (!conversation?.contact_id) {
    throw new TriggerError("conversation_not_found", "Conversation not found.", 404);
  }
  const contactId = conversation.contact_id as string;

  const last = must(
    await db
      .from("messages")
      .select("created_at")
      .eq("conversation_id", conversationId)
      .eq("sender_type", "customer")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  );
  if (!last || Date.now() - Date.parse(last.created_at as string) >= REPLY_WINDOW_MINUTES * 60_000) {
    throw new TriggerError(
      "session_expired",
      "The customer hasn't written in the last 24 hours, so a chatbot can't be started. Send a template first.",
      409,
    );
  }

  const activeRun = must(
    await db.from("flow_runs").select("id, flow_id").eq("account_id", accountId).eq("contact_id", contactId).eq("status", "active").limit(1).maybeSingle(),
  );
  if (activeRun) {
    if (!args.replaceRunning) {
      const running = must(await db.from("flows").select("name").eq("id", activeRun.flow_id).maybeSingle());
      throw runningError(running?.name as string | undefined);
    }
    must(
      await db
        .from("flow_runs")
        .update({ status: "paused_by_agent", ended_at: new Date().toISOString(), end_reason: "replaced_by_agent", wake_at: null })
        .eq("id", activeRun.id)
        .eq("status", "active"),
    );
  }

  const started = await startFlowForContact({
    accountId,
    flowId,
    contactId,
    conversationId,
    startedBy: await withName(accountId, args.startedBy),
  });
  if (!started.ok) {
    // Another start won the race for this contact.
    if (started.busy) throw runningError();
    throw new TriggerError("internal", "The chatbot could not be started. Try again.", 500);
  }

  const run = must(await db.from("flow_runs").select("status").eq("id", started.runId).maybeSingle());
  if (run?.status === "failed") {
    const event = must(
      await db
        .from("flow_run_events")
        .select("payload")
        .eq("flow_run_id", started.runId)
        .eq("event_type", "error")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    );
    const detail = (event?.payload as { detail?: string } | null)?.detail;
    throw new TriggerError("chatbot_failed", detail || "The chatbot stopped with an error.", 502);
  }
  return { runId: started.runId };
}

/** Only decoration for the chat: never a reason not to start. */
async function withName(accountId: string, by: TriggerArgs["startedBy"]): Promise<StartedBy> {
  const db = supabaseAdmin();
  const { data } =
    by.source === "inbox"
      ? await db.from("profiles").select("name:full_name").eq("user_id", by.id).eq("account_id", accountId).maybeSingle()
      : await db.from("api_keys").select("name").eq("id", by.id).eq("account_id", accountId).maybeSingle();
  return { ...by, name: (data as { name?: string } | null)?.name || undefined };
}

function runningError(name?: string) {
  return new TriggerError(
    "chatbot_running",
    name ? `The chatbot "${name}" is already running for this contact.` : "A chatbot is already running for this contact.",
    409,
    name,
  );
}
