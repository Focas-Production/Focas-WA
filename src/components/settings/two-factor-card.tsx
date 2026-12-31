'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { getVerifiedFactorId } from '@/lib/auth/mfa-client';
import { useAuth } from '@/hooks/use-auth';
import { MfaEnroll } from '@/components/auth/mfa-enroll';
import { MfaVerify } from '@/components/auth/mfa-verify';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';

/**
 * Team-wide two-factor switch. Admins confirm with their own
 * authenticator (setting it up first if needed) in both directions, so
 * nobody can lock themselves out or switch it off with only a password.
 */
export function TwoFactorCard() {
  const t = useTranslations('TwoFactor');
  const { canManageMembers, profileLoading } = useAuth();
  const [required, setRequired] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<'verify' | 'setup' | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let active = true;
    createClient()
      .rpc('my_mfa_required')
      .then(({ data, error }) => {
        if (!active) return;
        if (error || typeof data !== 'boolean') setLoadFailed(true);
        else setRequired(data);
      });
    return () => {
      active = false;
    };
  }, []);

  const openDialog = async () => {
    setOpening(true);
    try {
      const factorId = await getVerifiedFactorId(createClient());
      setDialog(factorId ? 'verify' : 'setup');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('genericError'));
    } finally {
      setOpening(false);
    }
  };

  const apply = async () => {
    const next = !required;
    const res = await fetch('/api/account/mfa', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ required: next }),
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(payload.error || t('genericError'));
    }
    setRequired(next);
    setDialog(null);
    toast.success(next ? t('turnedOn') : t('turnedOff'));
  };

  const submitLabel = required ? t('turnOff') : t('turnOn');

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <ShieldCheck className="size-4 text-primary" />
            {t('cardTitle')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t('cardDesc')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadFailed ? (
            <p className="text-sm text-destructive">{t('loadFailed')}</p>
          ) : required === null || profileLoading ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : (
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm text-foreground">
                {required ? t('statusOn') : t('statusOff')}
                {!canManageMembers && (
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t('adminOnly')}
                  </span>
                )}
              </p>
              {canManageMembers && (
                <Switch
                  checked={required}
                  onCheckedChange={openDialog}
                  disabled={opening}
                  aria-label={t('cardTitle')}
                />
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {required ? t('turnOffTitle') : t('turnOnTitle')}
            </DialogTitle>
            <DialogDescription>
              {required ? t('turnOffDesc') : t('turnOnDesc')}
            </DialogDescription>
          </DialogHeader>
          {dialog === 'setup' && (
            <MfaEnroll
              // The app is saved once the code is accepted, so if the
              // switch itself fails, retry with the plain code form.
              onVerified={async () => {
                try {
                  await apply();
                } catch (err) {
                  setDialog('verify');
                  toast.error(
                    err instanceof Error ? err.message : t('genericError'),
                  );
                }
              }}
              submitLabel={submitLabel}
            />
          )}
          {dialog === 'verify' && (
            <MfaVerify onVerified={apply} submitLabel={submitLabel} />
          )}
          <Button
            type="button"
            variant="ghost"
            onClick={() => setDialog(null)}
          >
            {t('cancel')}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
