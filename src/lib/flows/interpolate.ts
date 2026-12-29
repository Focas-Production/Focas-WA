/**
 * `{{vars.answer}}` and `{{contact.name}}` placeholders in chatbot steps.
 * Anything missing becomes empty text.
 */

export const PLACEHOLDER = /\{\{\s*(vars|contact)\.([a-zA-Z0-9_]+)\s*\}\}/g;

/** Contact columns a step may use. */
export const CONTACT_PLACEHOLDERS = ["name", "phone", "email", "company"];

export interface PlaceholderValues {
  vars: Record<string, unknown>;
  contact?: Record<string, unknown>;
}

export function interpolateVars(
  template: string | undefined,
  values: PlaceholderValues,
  encode: (value: string, offset: number) => string = (v) => v,
): string {
  if (!template) return "";
  return template.replace(PLACEHOLDER, (_, ns: string, key: string, offset: number) => {
    const v =
      ns === "vars"
        ? values.vars[key]
        : CONTACT_PLACEHOLDERS.includes(key)
          ? values.contact?.[key]
          : undefined;
    return v === undefined || v === null ? "" : encode(String(v), offset);
  });
}

/** For web addresses: values are escaped, so an answer can't add parameters
 *  or change the host. A leading placeholder is a whole link and kept as is. */
export function interpolateUrl(template: string, values: PlaceholderValues): string {
  return interpolateVars(template.trim(), values, (v, offset) =>
    offset === 0 ? v : encodeURIComponent(v),
  );
}

/** For JSON text: quotes and line breaks in an answer stay inside the string. */
export function interpolateJson(template: string, values: PlaceholderValues): string {
  return interpolateVars(template, values, (v) => JSON.stringify(v).slice(1, -1));
}
