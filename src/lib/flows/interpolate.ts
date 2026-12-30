/**
 * `{{vars.answer}}`, `{{contact.name}}` and `{{custom.Field name}}`
 * placeholders in chatbot steps.
 * Anything missing becomes empty text.
 */

export const PLACEHOLDER = 
  /\{\{\s*(?:(vars|contact)\.([a-zA-Z0-9_]+)|custom\.([^{}]+?))\s*\}\}/g;

/** Contact columns a step may use. */
export const CONTACT_PLACEHOLDERS = ["name", "phone", "email", "company"];

export interface PlaceholderValues {
  vars: Record<string, unknown>;
  contact?: Record<string, unknown>;
  /** Custom field name → value. */
  custom?: Record<string, string>;
}

function customValue(custom: Record<string, string> | undefined, name: string) {
  const exact = name.trim();
  // "City" and "city" can be two fields, so capitals only decide as a last resort.
  if (custom && Object.hasOwn(custom, exact)) return custom[exact];
  const wanted = exact.toLowerCase();
  return Object.entries(custom ?? {}).find(([k]) => k.trim().toLowerCase() === wanted)?.[1];
}

export function interpolateVars(
  template: string | undefined,
  values: PlaceholderValues,
  encode: (value: string, offset: number) => string = (v) => v,
): string {
  if (!template) return "";
  return template.replace(PLACEHOLDER, (_, ns: string | undefined, key: string, field: string | undefined, offset: number) => {
    const v = field
      ? customValue(values.custom, field)
      : ns === "vars"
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
