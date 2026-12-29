'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Loader2, Sheet, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { SettingsPanelHead } from './settings-panel-head';

/** Connects the Google service account behind the chatbot's sheet step. */
export function GoogleSheetsSettings() {
  const t = useTranslations('Settings.googleSheets');
  const { canEditSettings } = useAuth();
  /** undefined while loading */
  const [email, setEmail] = useState<string | null | undefined>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/google', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setEmail((await res.json()).email);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const send = async (init: RequestInit, done: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/account/google', init);
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? t('error'));
      setEmail(json.email ?? null);
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file?: File) => {
    if (!file) return;
    if (file.size > 20_000) return void toast.error(t('wrongFile'));
    await send(
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: await file.text() }),
      },
      t('connected')
    );
  };

  return (
    <section className="animate-in fade-in-50 max-w-3xl duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      <Card>
        <CardContent className="space-y-4">
          {failed ? (
            <div className="flex items-center gap-3">
              <p className="text-destructive text-sm">{t('loadError')}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                {t('retry')}
              </Button>
            </div>
          ) : email === undefined ? (
            <Loader2 className="text-muted-foreground mx-auto h-5 w-5 animate-spin" />
          ) : (
            <>
              {email ? (
                <div>
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <Sheet className="h-4 w-4 text-emerald-500" />
                    {t('isConnected')}
                  </p>
                  <p className="text-muted-foreground mt-2 text-sm">{t('share')}</p>
                  <div className="bg-muted mt-2 flex items-center gap-2 rounded-md py-1 pr-1 pl-3">
                    <code className="min-w-0 flex-1 text-xs break-all">{email}</code>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('copy')}
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(email)
                          .then(() => toast.success(t('copied')))
                      }
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ) : (
                <ol className="text-muted-foreground list-decimal space-y-1.5 pl-5 text-sm">
                  {[1, 2, 3, 4].map((n) => (
                    <li key={n}>{t(`steps.${n}`)}</li>
                  ))}
                </ol>
              )}
              {canEditSettings ? (
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    aria-label={t('upload')}
                    onChange={(e) => {
                      void upload(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <Button
                    variant={email ? 'outline' : 'default'}
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                    {t(email ? 'replace' : 'upload')}
                  </Button>
                  {email && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      className="text-destructive hover:text-destructive"
                      onClick={() => {
                        if (window.confirm(t('disconnectConfirm'))) {
                          void send({ method: 'DELETE' }, t('disconnected'));
                        }
                      }}
                    >
                      {t('disconnect')}
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground text-xs">{t('adminOnly')}</p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
