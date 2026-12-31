'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { mfaNextPath } from '@/lib/auth/mfa';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { BrandLogo } from '@/components/layout/brand';
import { MfaEnroll } from './mfa-enroll';
import { MfaVerify } from './mfa-verify';

/** Full-page second login step: enter a code, or set the app up. */
export function MfaScreen({ mode }: { mode: 'verify' | 'setup' }) {
  // useSearchParams needs a Suspense boundary to prerender (see login).
  return (
    <Suspense fallback={null}>
      <MfaScreenInner mode={mode} />
    </Suspense>
  );
}

function MfaScreenInner({ mode }: { mode: 'verify' | 'setup' }) {
  const t = useTranslations('TwoFactor');
  const next = mfaNextPath(useSearchParams().get('next'));

  // Full-page navigation so the middleware sees the upgraded session
  // cookies, same as the login page.
  const onVerified = () => {
    window.location.href = next;
  };

  const signOut = async () => {
    await createClient().auth.signOut({ scope: 'local' });
    window.location.href = '/login';
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="justify-items-center text-center">
          <BrandLogo className="mb-3" />
          <CardTitle className="text-xl text-foreground">
            {mode === 'verify' ? t('verifyTitle') : t('setupTitle')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {mode === 'verify' ? t('verifyDesc') : t('setupDesc')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {mode === 'verify' ? (
            <MfaVerify onVerified={onVerified} />
          ) : (
            <MfaEnroll onVerified={onVerified} />
          )}
          {mode === 'verify' && (
            <p className="mt-4 text-center text-sm text-muted-foreground">
              {t('lostPhone')}
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            className="mt-2 w-full text-muted-foreground"
            onClick={signOut}
          >
            {t('signOut')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
