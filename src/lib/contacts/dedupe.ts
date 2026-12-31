import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhone, phonesMatch } from "@/lib/whatsapp/phone-utils";

/**
 * Contact de-duplication helpers, shared by the WhatsApp webhook, the
 * manual contact form, and CSV import so all paths agree on what
 * "same number" means (issue #212).
 *
 * The canonical key is `normalizePhone` (digits-only) — the same form
 * the DB stores in the generated `contacts.phone_normalized` column
 * and enforces unique per account. `phonesMatch` adds trunk-prefix
 * tolerance (last-8-digit match) for the softer "possible duplicate"
 * surfaces.
 */

/** Canonical de-dup key for a phone string (digits only). */
export function normalizeKey(phone: string): string {
  return normalizePhone(phone);
}

/** Minimal shape we need back from a contacts lookup. */
export interface ExistingContact {
  id: string;
  phone: string;
  name?: string | null;
  [key: string]: unknown;
}

/**
 * Find an existing contact in `accountId` whose phone matches `phone`,
 * or null. Pre-filters in SQL by the last-8-digit suffix (so we don't
 * pull every contact), then applies the strict `phonesMatch` in JS on
 * the small candidate set — the exact approach the webhook has used.
 */
export async function findExistingContact(
  db: SupabaseClient,
  accountId: string,
  phone: string,
): Promise<ExistingContact | null> {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;

  const suffix = normalized.length >= 8 ? normalized.slice(-8) : normalized;

  const { data, error } = await db
    .from("contacts")
    .select("*")
    .eq("account_id", accountId)
    // The digits-only column (migration 022): `phone` may hold spaces or dashes.
    .like("phone_normalized", `%${suffix}`);

  if (error || !data) return null;

  return (
    (data as ExistingContact[]).find((c) => phonesMatch(c.phone, phone)) ?? null
  );
}

/** Digits a country code can have. */
const isCountryCodeLength = (n: number) => n >= 1 && n <= 3;

export interface PhoneMatch {
  contact: ExistingContact | null;
  /** No match, but a contact has this number with a country code in front. */
  missingCountryCode: boolean;
}

/**
 * The contact a caller means by `phone`, for the public API. Unlike
 * `findExistingContact`, two people whose numbers merely end alike are never
 * confused: every digit has to agree.
 *
 * A contact saved without its country code ("98765 43210") is still found by
 * the full number. The reverse is not guessed, only reported, because the
 * country is unknown; a leading "+" says the number is complete as it is.
 * Throws when the lookup fails, so that isn't mistaken for "no such contact".
 */
export async function matchContactByPhone(
  db: SupabaseClient,
  accountId: string,
  phone: string,
): Promise<PhoneMatch> {
  const digits = normalizePhone(phone);
  if (digits.length < 7) return { contact: null, missingCountryCode: false };

  const { data, error } = await db
    .from("contacts")
    .select("*")
    .eq("account_id", accountId)
    .like("phone_normalized", `%${digits.slice(-8)}`);
  if (error) throw new Error(`contact lookup failed: ${error.message}`);

  const candidates = (data ?? []) as ExistingContact[];
  const contact =
    candidates.find((c) => normalizePhone(c.phone) === digits) ??
    candidates.find((c) => {
      const local = normalizePhone(c.phone).replace(/^0+/, "");
      return (
        local.length >= 10 &&
        digits.endsWith(local) &&
        isCountryCodeLength(digits.length - local.length)
      );
    }) ??
    null;
  const missingCountryCode =
    !contact &&
    !phone.trim().startsWith("+") &&
    candidates.some((c) => {
      const saved = normalizePhone(c.phone);
      return (
        saved.endsWith(digits) &&
        isCountryCodeLength(saved.length - digits.length)
      );
    });
  return { contact, missingCountryCode };
}

/**
 * True when an existing contact is an *exact* normalized match for
 * `phone` (vs only a fuzzy trunk-variant match). The form hard-blocks
 * exact matches but only warns on fuzzy ones.
 */
export function isExactMatch(existing: ExistingContact, phone: string): boolean {
  return normalizeKey(existing.phone) === normalizeKey(phone);
}

/**
 * True for a Postgres unique-constraint violation (SQLSTATE 23505).
 * Used as the backstop when the DB unique index rejects a racing or
 * format-equal insert that slipped past the in-app check.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { code?: string }).code === "23505";
}

/**
 * De-duplicate parsed CSV rows by normalized phone, keeping the first
 * occurrence of each. Rows with an empty normalized phone are dropped
 * (they can't be a valid contact). Returns the unique rows plus the
 * count removed as in-file duplicates.
 */
export function dedupeByPhone<T extends { phone: string }>(
  rows: T[],
): { unique: T[]; duplicates: number } {
  const seen = new Set<string>();
  const unique: T[] = [];
  let duplicates = 0;

  for (const row of rows) {
    const key = normalizeKey(row.phone);
    if (!key) {
      duplicates++;
      continue;
    }
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    unique.push(row);
  }

  return { unique, duplicates };
}
