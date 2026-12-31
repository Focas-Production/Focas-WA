import type { SupabaseClient } from '@supabase/supabase-js';

/** The user's verified authenticator, if any (asks the auth server). */
export async function getVerifiedFactorId(
  supabase: SupabaseClient,
): Promise<string | null> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  return data.totp[0]?.id ?? null;
}

/**
 * Supabase refuses password and email changes from a password-only
 * session when the user has an authenticator, even while the team
 * switch is off. True when a code has to be entered first.
 */
export async function needsMfaCode(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  if (data.currentLevel === 'aal2') return false;
  return (await getVerifiedFactorId(supabase)) !== null;
}
