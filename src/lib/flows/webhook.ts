/** The chatbot's Webhook step: call the customer's own system and keep
 *  parts of its JSON answer for later steps. */

import { isDeliverableUrl } from "@/lib/webhooks/ssrf";
import {
  interpolateJson,
  interpolateUrl,
  interpolateVars,
  type PlaceholderValues,
} from "./interpolate";
import type { WebhookNodeConfig } from "./types";
import { fillWebhookFields, webhookBodyMode } from "./webhook-body";

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_VALUE_LENGTH = 2000;
/** Set by us or by fetch; letting a step override them breaks the request. */
const RESERVED_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection"]);

/** `data.items.0.name` → the value there, as text. Undefined when absent. */
export function pickValue(json: unknown, path: string): string | undefined {
  let at: unknown = json;
  for (const part of path.trim().replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, part)) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  if (at === undefined || at === null) return undefined;
  const text = typeof at === "object" ? JSON.stringify(at) : String(at);
  return text.slice(0, MAX_VALUE_LENGTH);
}

async function readLimited(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("the response is larger than 256 KB");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Throws when the request can't be made or doesn't succeed. */
export async function runWebhookStep(
  cfg: WebhookNodeConfig,
  values: PlaceholderValues & { conversationId: string | null },
): Promise<{ status: number; vars: Record<string, string> }> {
  const post = cfg.method !== "GET";
  const fields = fillWebhookFields(cfg.fields, values);
  let url = interpolateUrl(cfg.url, values);
  if (!post && Object.keys(fields).length > 0) {
    const withFields = new URL(url);
    for (const [k, v] of Object.entries(fields)) withFields.searchParams.append(k, v);
    url = withFields.href;
  }
  // Checked after filling in placeholders: an answer could name the host.
  if (!(await isDeliverableUrl(url))) throw new Error("this address is not allowed");

  const headers: Record<string, string> = {};
  for (const h of cfg.headers ?? []) {
    const name = h.name?.trim();
    if (!name || RESERVED_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = interpolateVars(h.value, values).replace(/[\r\n]+/g, " ");
  }

  if (post && !Object.keys(headers).some((n) => n.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  // Names starting with _ are the engine's own bookkeeping.
  const answers = Object.fromEntries(
    Object.entries(values.vars).filter(([k]) => !k.startsWith("_")),
  );
  const mode = webhookBodyMode(cfg);
  const body = () => {
    if (mode === "fields") return JSON.stringify(fields);
    if (mode === "json" && cfg.body?.trim()) return interpolateJson(cfg.body, values);
    return JSON.stringify({
      conversation_id: values.conversationId,
      contact: values.contact ?? null,
      custom_fields: values.custom,
      vars: answers,
    });
  };
  const res = await fetch(url, {
    method: post ? "POST" : "GET",
    headers,
    body: post ? body() : undefined,
    // A public address could redirect to an internal one.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`the server answered ${res.status}`);
  }

  const wanted = cfg.save ?? [];
  if (wanted.length === 0) {
    await res.body?.cancel();
    return { status: res.status, vars: {} };
  }
  let json: unknown;
  try {
    json = JSON.parse(await readLimited(res));
  } catch (err) {
    throw err instanceof SyntaxError ? new Error("the response is not JSON") : err;
  }
  const vars: Record<string, string> = {};
  for (const { path, var_key } of wanted) {
    // Missing values are cleared, so an old answer can't pass for a new one.
    if (var_key && !var_key.startsWith("_")) vars[var_key] = pickValue(json, path) ?? "";
  }
  return { status: res.status, vars };
}
