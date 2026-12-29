import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatbotDraft } from "./transfer";
import type { FlowRow } from "./types";

/** Insert a chatbot with its steps as a draft; leaves nothing behind when
 *  the steps are refused. */
export async function createDraft(
  admin: SupabaseClient,
  owner: { accountId: string; userId: string },
  { nodes, ...flow }: ChatbotDraft,
): Promise<FlowRow> {
  const { data, error } = await admin
    .from("flows")
    .insert({
      ...flow,
      account_id: owner.accountId,
      user_id: owner.userId,
      status: "draft",
    })
    .select()
    .single();
  if (error || !data) throw new Error(error?.message ?? "insert failed");
  const { error: nodesErr } = await admin.rpc("replace_flow_nodes", {
    p_flow_id: data.id,
    p_nodes: nodes,
  });
  if (nodesErr) {
    await admin.from("flows").delete().eq("id", data.id);
    throw new Error(nodesErr.message);
  }
  return data as FlowRow;
}
