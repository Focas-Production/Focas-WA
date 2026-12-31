'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { getVerifiedFactorId } from '@/lib/auth/mfa-client';
import { Button } from '@/components/ui/button';
import { MFA_CODE_LENGTH, MfaCodeInput } from './mfa-code-input';

/**
 * Asks for an authenticator code and lifts this session to aal2.
 * `onVerified` may be async; the form stays busy until it settles.
 */
export function MfaVerify({
  onVerified,
  submitLabel,
}: {
  onVerified: () => void | Promise<void>;
  submitLabel?: string;
}) {
  const t = useTranslations('TwoFactor');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Rendered inside dialogs that sit in other forms' React trees.
    e.stopPropagation();
    setError(null);
    setBusy(true);
    try {
      const supabase = createClient();
      const factorId = await getVerifiedFactorId(supabase);
      if (!factorId) {
        setError(t('noFactor'));
        return;
      }
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code,
      });
      if (verifyError) {
        setCode('');
        setError(
          verifyError.code === 'mfa_verification_failed'
            ? t('wrongCode')
            : verifyError.message,
        );
        return;
      }
      await onVerified();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('genericError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <MfaCodeInput
        id="mfa-code"
        value={code}
        onChange={setCode}
        disabled={busy}
        autoFocus
      />
      <Button
        type="submit"
        className="h-10 w-full"
        disabled={busy || code.length !== MFA_CODE_LENGTH}
      >
        {busy && <Loader2 className="size-4 animate-spin" />}
        {submitLabel ?? t('verify')}
      </Button>
    </form>
  );
}
