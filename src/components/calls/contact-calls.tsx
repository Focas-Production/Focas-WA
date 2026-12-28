'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Phone } from 'lucide-react';

import { CallListItem } from '@/components/calls/call-list-item';
import { useCalling } from '@/components/calls/call-provider';
import type { WhatsAppCall } from '@/lib/calls/types';
import { createClient } from '@/lib/supabase/client';

/** Recent calls in the inbox contact sidebar; nothing for coexistence numbers. */
export function ContactCalls({ contactId }: { contactId: string }) {
  const t = useTranslations('Calls');
  const { available, revision } = useCalling();
  const [calls, setCalls] = useState<WhatsAppCall[]>([]);

  useEffect(() => {
    if (!available) return;
    let stale = false;
    createClient()
      .from('whatsapp_calls')
      .select('*')
      .eq('contact_id', contactId)
      .order('started_at', { ascending: false })
      .limit(10)
      .then(({ data }) => {
        if (!stale) setCalls((data ?? []) as WhatsAppCall[]);
      });
    return () => {
      stale = true;
    };
  }, [available, contactId, revision]);

  if (!available) return null;

  return (
    <>
      <div className="my-4 border-t border-border" />
      <div>
        <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <Phone className="h-3 w-3" />
          {t('title')}
        </div>
        <div className="mt-2 space-y-2">
          {calls.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">{t('empty')}</p>
          ) : (
            calls.map((call) => (
              <div key={call.id} className="rounded-lg bg-muted px-3 py-2">
                <CallListItem call={call} />
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
