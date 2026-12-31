'use client';

import { useTranslations } from 'next-intl';
import { format } from 'date-fns';
import { PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing } from 'lucide-react';

import { displayStatus, formatDuration, type WhatsAppCall } from '@/lib/calls/types';
import { cn } from '@/lib/utils';

/** One call-log line. `showCaller` is off where the contact is already shown. */
export function CallListItem({
  call,
  showCaller = false,
}: {
  call: WhatsAppCall;
  showCaller?: boolean;
}) {
  const t = useTranslations('Calls');
  const status = displayStatus(call);
  const bad = status === 'missed' || status === 'failed';
  const Icon =
    status === 'missed'
      ? PhoneMissed
      : status === 'rejected' || status === 'failed'
        ? PhoneOff
        : call.direction === 'outbound'
          ? PhoneOutgoing
          : PhoneIncoming;

  return (
    <div className="flex items-center gap-3">
      <Icon
        className={cn('size-4 shrink-0', bad ? 'text-destructive' : 'text-muted-foreground')}
      />
      <div className="min-w-0 flex-1">
        {showCaller ? (
          <p className="truncate text-sm font-medium text-foreground">
            {call.caller_name || call.caller_phone || t('unknownCaller')}
            {call.caller_name && call.caller_phone ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {call.caller_phone}
              </span>
            ) : null}
          </p>
        ) : null}
        <p className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>
          {t(call.direction === 'outbound' ? 'outgoing' : 'incomingShort')} · {t(`status.${status}`)}
          {call.duration_seconds ? ` · ${formatDuration(call.duration_seconds)}` : ''}
        </p>
      </div>
      <time dateTime={call.started_at} className="shrink-0 text-[11px] text-muted-foreground">
        {format(new Date(call.started_at), 'MMM d, HH:mm')}
      </time>
    </div>
  );
}
