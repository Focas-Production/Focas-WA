'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useCalling } from '@/components/calls/call-provider';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';

/** Settings → Calling. Only reachable for non-coexistence numbers. */
export function CallingSettings() {
  const t = useTranslations('Settings.calling');
  const { canEditSettings } = useAuth();
  const { enabled, refresh } = useCalling();
  const [saving, setSaving] = useState(false);

  const toggle = async (next: boolean) => {
    setSaving(true);
    try {
      const res = await fetch('/api/whatsapp/calling', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? t('saveFailed'));
      toast.success(next ? t('turnedOn') : t('turnedOff'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      await refresh();
      setSaving(false);
    }
  };

  return (
    <div>
      <SettingsPanelHead title={t('title')} description={t('description')} />
      <Card>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">{t('incoming')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('incomingHint')}</p>
            </div>
            <Switch
              aria-label={t('incoming')}
              checked={enabled}
              onCheckedChange={toggle}
              disabled={saving || !canEditSettings}
            />
          </div>
          <div className="border-t border-border pt-4 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t('beforeTitle')}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>{t('before1')}</li>
              <li>{t('before2')}</li>
              <li>{t('before3')}</li>
              <li>{t('before4')}</li>
            </ul>
          </div>
        </CardContent>
      </Card>
      {enabled && canEditSettings ? <PermissionTemplateCard /> : null}
    </div>
  );
}

/** Lets agents ask for call permission outside the 24-hour window. */
function PermissionTemplateCard() {
  const t = useTranslations('Settings.calling');
  const [template, setTemplate] = useState<{ status: string | null; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (method: 'GET' | 'POST') => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch('/api/whatsapp/calling/template', { method, cache: 'no-store' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? t('templateFailed'));
        setTemplate(body);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('templateFailed'));
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void load('GET');
  }, [load]);

  const status = template?.status;
  return (
    <Card className="mt-4">
      <CardContent className="space-y-3">
        <div>
          <p className="text-sm font-medium text-foreground">{t('templateTitle')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('templateHint')}</p>
        </div>
        {template ? (
          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-foreground">{template.body}</p>
        ) : null}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <div className="flex items-center gap-3">
          {template && !status ? (
            <Button size="sm" disabled={busy} onClick={() => load('POST')}>
              {t('templateCreate')}
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => load('GET')}>
              {t('templateRefresh')}
            </Button>
          )}
          {status ? (
            <span className="text-xs text-muted-foreground">
              {status === 'APPROVED'
                ? t('templateApproved')
                : status === 'PENDING' || status === 'IN_APPEAL'
                  ? t('templatePending')
                  : t('templateProblem', { status })}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
