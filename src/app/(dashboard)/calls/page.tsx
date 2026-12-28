'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';

import { CallButton } from '@/components/calls/call-button';
import { CallListItem } from '@/components/calls/call-list-item';
import { useCalling } from '@/components/calls/call-provider';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import type { WhatsAppCall } from '@/lib/calls/types';
import { createClient } from '@/lib/supabase/client';

const PAGE_SIZE = 100;

export default function CallsPage() {
  const t = useTranslations('Calls');
  const router = useRouter();
  const { accountId } = useAuth();
  const { available, loaded, revision } = useCalling();
  const [calls, setCalls] = useState<WhatsAppCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Coexistence numbers have no calling — the page doesn't exist for them.
  useEffect(() => {
    if (loaded && !available) router.replace('/dashboard');
  }, [loaded, available, router]);

  useEffect(() => {
    if (!accountId || !available) return;
    let stale = false;
    createClient()
      .from('whatsapp_calls')
      .select('*')
      .eq('account_id', accountId)
      .order('started_at', { ascending: false })
      .limit(PAGE_SIZE)
      .then(({ data, error: fetchError }) => {
        if (stale) return;
        setError(fetchError?.message ?? null);
        if (data) setCalls(data as WhatsAppCall[]);
      });
    return () => {
      stale = true;
    };
  }, [accountId, available, revision]);

  if (!available || (!calls && !error)) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="size-5 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('title')}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t('pageDesc', { count: PAGE_SIZE })}</p>
      {error ? <p className="mt-6 text-sm text-red-500">{error}</p> : null}
      {calls?.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">{t('empty')}</p>
      ) : null}
      {calls?.length ? (
        <Card className="mt-6 gap-0 divide-y divide-border py-0">
          {calls.map((call) => (
            <div key={call.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <CallListItem call={call} showCaller />
              </div>
              {call.contact_id && call.caller_phone ? (
                <CallButton
                  contact={{ id: call.contact_id, name: call.caller_name || call.caller_phone }}
                />
              ) : null}
            </div>
          ))}
        </Card>
      ) : null}
    </div>
  );
}
