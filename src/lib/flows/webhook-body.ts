/** What a Webhook step sends. Shared by the runner, the checks and the
 *  editor's preview, so it must stay free of server-only imports. */

import { interpolateVars, PLACEHOLDER, type PlaceholderValues } from "./interpolate";
import type { WebhookField, WebhookNodeConfig } from "./types";

export type WebhookBodyMode = "fields" | "all" | "json";

/** Steps saved before the mode existed have either a JSON body or nothing. */
export function webhookBodyMode(
  cfg: Pick<WebhookNodeConfig, "body" | "body_mode">,
): WebhookBodyMode {
  if (cfg.body_mode === "fields" || cfg.body_mode === "all" || cfg.body_mode === "json") {
    return cfg.body_mode;
  }
  return cfg.body?.trim() ? "json" : "all";
}

/** The rows as saved; an imported file can hold anything. */
export function webhookFields(raw: unknown): WebhookField[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f) => typeof f === "object" && f !== null)
    .map((f) => ({ ...f, name: String(f.name ?? ""), value: String(f.value ?? "") }));
}

/** The chosen fields as JSON text to go on editing by hand. */
export function webhookFieldsToJson(fields: WebhookField[]): string {
  return JSON.stringify(
    Object.fromEntries(fields.map((f) => [f.name.trim(), f.value])),
    null,
    2,
  ).replace(PLACEHOLDER, (code) =>
    // A quote in a field's name must stay as it is to be recognised.
    JSON.parse(`"${code}"`),
  );
}

/** The chosen fields as name → value, unnamed rows left out. */
export function fillWebhookFields(
  fields: WebhookField[] | undefined,
  values: PlaceholderValues,
): Record<string, string> {
  return Object.fromEntries(
    webhookFields(fields)
      .filter((f) => f.name.trim())
      .map((f) => [f.name.trim(), interpolateVars(f.value, values)]),
  );
}
