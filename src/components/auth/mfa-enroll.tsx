'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { MFA_CODE_LENGTH, MfaCodeInput } from './mfa-code-input';

const QR_PREFIX = 'data:image/svg+xml;utf-8,';

interface Enrollment {
  factorId: string;
  qr: string;
  secret: string;
}

/** auth-js returns raw SVG in the data URI; a '#' in it would cut it short. */
function encodeQr(uri: string): string {
  return uri.startsWith(QR_PREFIX)
    ? `data:image/svg+xml;utf-8,${encodeURIComponent(uri.slice(QR_PREFIX.length))}`
    : uri;
}

/** QR code, manual key and first code. Lifts this session to aal2. */
export function MfaEnroll({
  onVerified,
  submitLabel,
}: {
  onVerified: () => void | Promise<void>;
  submitLabel?: string;
}) {
  const t = useTranslations('TwoFactor');
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [startFailed, setStartFailed] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = useCallback(async () => {
    const supabase = createClient();
    try {
      // Drop setups that were started but never confirmed.
      const { data: factors, error: listError } =
        await supabase.auth.mfa.listFactors();
      if (listError) throw listError;
      for (const factor of factors.all) {
        if (factor.status !== 'verified') {
          await supabase.auth.mfa.unenroll({ factorId: factor.id });
        }
      }

      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        issuer: 'FOCAS CRM',
      });
      if (enrollError) throw enrollError;
      setEnrollment({
        factorId: data.id,
        qr: encodeQr(data.totp.qr_code),
        secret: data.totp.secret,
      });
    } catch (err) {
      console.error('[MfaEnroll] enroll failed:', err);
      setStartFailed(true);
    }
  }, []);

  // Strict Mode runs effects twice; a second enroll would invalidate the
  // QR code from the first.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!enrollment) return;
    setError(null);
    setBusy(true);
    try {
      const { error: verifyError } =
        await createClient().auth.mfa.challengeAndVerify({
          factorId: enrollment.factorId,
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

  if (startFailed) {
    return (
      <div className="flex flex-col gap-4">
        <p role="alert" className="text-sm text-destructive">
          {t('setupFailed')}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setStartFailed(false);
            void start();
          }}
        >
          {t('tryAgain')}
        </Button>
      </div>
    );
  }

  if (!enrollment) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>{t('stepInstall')}</li>
        <li>{t('stepScan')}</li>
        <li>{t('stepCode')}</li>
      </ol>

      {/* White backing keeps the code scannable in dark mode. */}
      <div className="self-center rounded-lg bg-white p-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- inline data URI */}
        <img src={enrollment.qr} alt={t('qrAlt')} width={176} height={176} />
      </div>

      <div className="text-center text-xs text-muted-foreground">
        {t('manualKey')}
        <code className="mt-1 block font-mono break-all text-foreground select-all">
          {enrollment.secret}
        </code>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      <MfaCodeInput
        id="mfa-enroll-code"
        value={code}
        onChange={setCode}
        disabled={busy}
      />
      <Button
        type="submit"
        className="h-10 w-full"
        disabled={busy || code.length !== MFA_CODE_LENGTH}
      >
        {busy && <Loader2 className="size-4 animate-spin" />}
        {submitLabel ?? t('finishSetup')}
      </Button>
    </form>
  );
}
