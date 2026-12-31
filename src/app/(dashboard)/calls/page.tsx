'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Phone } from 'lucide-react';

import { CallButton } from '@/components/calls/call-button';
import { CallListItem } from '@/components/calls/call-list-item';
import { useCalling } from '@/components/calls/call-provider';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { PageLoading } from '@/components/ui/page-loading';
import { EmptyState } from '@/components/ui/empty-state';
import { useAuth } from '@/hooks/use-auth';
import { usePagination } from '@/hooks/use-pagination';
import type { WhatsAppCall } from '@/lib/calls/types';
import { PAST_END, pageRange } from '@/lib/pagination';
import { createClient } from '@/lib/supabase/client';

export default function CallsPage() {
  const t = useTranslations('Calls');
  const router = useRouter();
  const { accountId } = useAuth();
  const { available, loaded, revision } = useCalling();
  const [calls, setCalls] = useState<WhatsAppCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const { page, pageSize, setPage, setPageSize } = usePagination('calls');

  // Coexistence numbers have no calling — the page doesn't exist for them.
  useEffect(() => {
    if (loaded && !available) router.replace('/dashboard');
  }, [loaded, available, router]);

  useEffect(() => {
    if (!accountId || !available) return;
    let stale = false;
    createClient()
      .from('whatsapp_calls')
      .select('*', { count: 'exact' })
      .eq('account_id', accountId)
      .order('started_at', { ascending: false })
      .order('id')
      .range(...pageRange(page, pageSize))
      .then(({ data, count, error: fetchError }) => {
        if (stale) return;
        if (fetchError?.code === PAST_END && page > 0) {
          setPage(page - 1);
          return;
        }
        setError(fetchError?.message ?? null);
        if (data) {
          setCalls(data as WhatsAppCall[]);
          setTotal(count ?? 0);
        }
      });
    return () => {
      stale = true;
    };
  }, [accountId, available, revision, page, pageSize, setPage]);

  if (!available || (!calls && !error)) {
    return (
      <PageLoading />
    );
  }

  return (
    <div>
      <PageHeader
        title={t('title')}
        description={t('pageDesc')}
      />
      {error ? <p className="mt-6 text-sm text-destructive">{error}</p> : null}
      {calls?.length === 0 ? <EmptyState icon={Phone} title={t('empty')} className="mt-6" /> : null}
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
      <Pagination
        page={page}
        pageSize={pageSize}
        total={total}
        setPage={setPage}
        setPageSize={setPageSize}
        className="mt-4"
      />
    </div>
  );
}
