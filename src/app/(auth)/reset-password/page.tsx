'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { needsMfaCode } from '@/lib/auth/mfa-client';
import { MfaCodeDialog } from '@/components/auth/mfa-code-dialog';
import { BrandLogo } from '@/components/layout/brand';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const MIN_PASSWORD = 8;

/**
 * Landing page of the password-reset email. /auth/callback has already
 * turned the link into a session; without one the link was expired or
 * used. A user with an authenticator must also enter a code — the email
 * link alone is not enough.
 */
export default function ResetPasswordPage() {
  const t = useTranslations('ResetPassword');
  const [session, setSession] = useState<'loading' | 'valid' | 'invalid'>(
    'loading',
  );
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);

  useEffect(() => {
    let active = true;
    createClient()
      .auth.getUser()
      .then(({ data }) => {
        if (active) setSession(data.user ? 'valid' : 'invalid');
      })
      .catch(() => {
        if (active) setSession('invalid');
      });
    return () => {
      active = false;
    };
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const { error: updateError } = await createClient().auth.updateUser({
        password,
      });
      if (updateError) {
        setError(updateError.message);
        return;
      }
      window.location.href = '/dashboard';
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(t('tooShort', { min: MIN_PASSWORD }));
      return;
    }
    if (password !== confirm) {
      setError(t('mismatch'));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (await needsMfaCode(createClient())) {
        setCodeOpen(true);
        return;
      }
      await save();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="justify-items-center text-center">
          <BrandLogo className="mb-3" />
          <CardTitle className="text-xl text-foreground">
            {session === 'invalid' ? t('invalidTitle') : t('title')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {session === 'invalid'
              ? t('invalidDesc')
              : t('description', { min: MIN_PASSWORD })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {session === 'loading' && (
            <div className="flex justify-center py-6">
              <Loader2 className="size-6 animate-spin text-primary" />
            </div>
          )}
          {session === 'invalid' && (
            <Link
              href="/forgot-password"
              className="block text-center text-sm text-primary hover:text-primary/80"
            >
              {t('requestNew')}
            </Link>
          )}
          {session === 'valid' && (
            <form onSubmit={onSubmit} className="flex flex-col gap-4">
              {error && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                >
                  {error}
                </p>
              )}
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-password">{t('newPassword')}</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="confirm-password">{t('confirmPassword')}</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>
              <Button type="submit" className="h-10 w-full" disabled={saving}>
                {saving && <Loader2 className="size-4 animate-spin" />}
                {t('save')}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
      <MfaCodeDialog
        open={codeOpen}
        onOpenChange={setCodeOpen}
        onVerified={async () => {
          setCodeOpen(false);
          await save();
        }}
      />
    </div>
  );
}
