'use client';

// Settings → Webhooks → Logs: every event sent to an endpoint, with how it
// went, its retries and the exact payload.

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Copy, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { usePagination } from '@/hooks/use-pagination';
import { useTheme } from '@/hooks/use-theme';
import { cn } from '@/lib/utils';
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events';

interface Delivery {
  id: string;
  endpoint_id: string;
  url: string;
  event: string;
  /** Null once removed, after 30 days. */
  payload: string | null;
  is_test: boolean;
  status: 'pending' | 'delivered' | 'failed' | 'held';
  attempts: number;
  next_attempt_at: string;
  response_status: number | null;
  error: string | null;
  last_attempt_at: string | null;
  created_at: string;
}

const ALL = 'all';
const STATUSES = [ALL, 'delivered', 'failed', 'pending'] as const;
const RANGES = [1, 7, 30, 365] as const;
const CUSTOM = 0;

/** YYYY-MM-DD of the day `ago` days back, in the viewer's time zone. */
function day(ago: number): string {
  const d = new Date();
  d.setDate(d.getDate() - ago);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Local midnight at the start of that day, or `plus` days later. */
function midnight(date: string, plus = 0): string | null {
  const d = new Date(`${date}T00:00`);
  if (Number.isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + plus);
  return d.toISOString();
}

const KNOWN_ERRORS = [
  'timeout',
  'connection',
  'blocked_url',
  'secret',
  'switched_off',
];

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

export function WebhookLogs({
  endpoints,
  endpointId,
  onEndpointChange,
  onResent,
}: {
  endpoints: { id: string; url: string }[];
  /** null = every endpoint */
  endpointId: string | null;
  onEndpointChange: (id: string | null) => void;
  onResent: () => void;
}) {
  const t = useTranslations('Settings.webhooks');
  const locale = useLocale();
  const [event, setEvent] = useState<string>(ALL);
  const [status, setStatus] = useState<(typeof STATUSES)[number]>(ALL);
  const [days, setDays] = useState<number>(7);
  // Used when `days` is CUSTOM. Both included; empty = no limit on that side.
  const [from, setFrom] = useState(() => day(6));
  const [to, setTo] = useState(() => day(0));
  const { mode } = useTheme();
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [total, setTotal] = useState(0);
  const { page, pageSize, setPage, setPageSize } = usePagination(
    'webhook-logs',
    [days, from, to, endpointId, event, status]
  );
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Only the newest request may fill the table.
  const request = useRef(0);
  const details = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async () => {
      const mine = ++request.current;
      setBusy(true);
      const query = new URLSearchParams({
        page: String(page),
        limit: String(pageSize),
      });
      if (days === CUSTOM) {
        // Picked the wrong way round: still the days between them.
        const [first, last] = from && to && from > to ? [to, from] : [from, to];
        const start = midnight(first);
        const end = midnight(last, 1);
        if (start) query.set('from', start);
        if (end) query.set('to', end);
        if (!start && !end) query.set('days', '365');
      } else {
        query.set('days', String(days));
      }
      if (endpointId) query.set('endpoint_id', endpointId);
      if (event !== ALL) query.set('event', event);
      if (status !== ALL) query.set('status', status);
      try {
        const res = await fetch(`/api/account/webhooks/deliveries?${query}`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          deliveries: Delivery[];
          total: number;
        };
        if (mine !== request.current) return;
        // The rows of this page are gone since.
        if (data.deliveries.length === 0 && page > 0) {
          setPage(page - 1);
          return;
        }
        setRows(data.deliveries);
        setTotal(data.total);
        setFailed(false);
      } catch {
        if (mine !== request.current) return;
        setFailed(true);
      } finally {
        if (mine === request.current) setBusy(false);
      }
    },
    [days, from, to, endpointId, event, status, page, pageSize, setPage]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const selected = rows?.find((r) => r.id === selectedId) ?? rows?.[0] ?? null;

  const time = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      // The log goes back a year: tell this December from the last one.
      ...(new Date(iso).getFullYear() !== new Date().getFullYear() && {
        year: 'numeric',
      }),
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  const eventName = (name: string) =>
    t(`eventNames.${name.replace(/\./g, '_')}`);

  function outcome(d: Delivery): string {
    if (d.status === 'held') return t('logs.held');
    if (d.response_status) return String(d.response_status);
    if (d.error && KNOWN_ERRORS.includes(d.error)) {
      return t(`logs.errors.${d.error}`);
    }
    return t(`logs.${d.status}`);
  }

  function explanation(d: Delivery): string {
    if (d.payload === null) return t('logs.expiredHint');
    if (d.status === 'held') return t('logs.heldHint');
    if (d.status === 'delivered') return t('logs.deliveredHint');
    if (d.status === 'pending') {
      return d.last_attempt_at
        ? t('logs.retryingHint', { time: time(d.next_attempt_at) })
        : t('logs.sendingHint');
    }
    if (d.response_status === 410) return t('logs.goneHint');
    if (d.error && KNOWN_ERRORS.includes(d.error)) {
      return t(`logs.errorHints.${d.error}`);
    }
    return t('logs.failedHint');
  }

  function show(id: string) {
    setSelectedId(id);
    // On a narrow screen the details are above the list, maybe out of view.
    details.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function resend(d: Delivery) {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/account/webhooks/deliveries/${d.id}/resend`,
        { method: 'POST' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(payload.error || t('resendFailed'));
        return;
      }
      toast.success(t('resent', { count: 1 }));
      onResent();
    } catch {
      toast.error(t('networkError'));
    } finally {
      setBusy(false);
    }
    // Give the immediate attempt a moment before looking.
    setTimeout(() => void load(), 1500);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('logs.copied'));
    } catch {
      toast.error(t('logs.copyFailed'));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={[
            { value: ALL, label: t('logs.allEndpoints') },
            ...endpoints.map((e) => ({ value: e.id, label: e.url })),
          ]}
          value={endpointId ?? ALL}
          onValueChange={(v) => onEndpointChange(v === ALL ? null : v)}
        >
          <SelectTrigger
            className="w-full sm:w-64"
            aria-label={t('logs.endpoint')}
          >
            <SelectValue className="truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('logs.allEndpoints')}</SelectItem>
            {endpoints.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.url}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={[
            { value: ALL, label: t('logs.allEvents') },
            ...WEBHOOK_EVENTS.map((e) => ({ value: e, label: eventName(e) })),
          ]}
          value={event}
          onValueChange={(v) => setEvent(v ?? ALL)}
        >
          <SelectTrigger
            className="w-full sm:w-52"
            aria-label={t('logs.event')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('logs.allEvents')}</SelectItem>
            {WEBHOOK_EVENTS.map((e) => (
              <SelectItem key={e} value={e}>
                {eventName(e)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Choice
          label={t('logs.period')}
          options={[
            ...RANGES.map((d) => ({
              value: d as number,
              label: t('logs.days', { count: d }),
            })),
            { value: CUSTOM, label: t('logs.custom') },
          ]}
          value={days}
          onChange={setDays}
        />
        {days === CUSTOM && (
          <div className="flex w-full items-center gap-2 sm:w-auto">
            {(
              [
                ['from', from, setFrom],
                ['to', to, setTo],
              ] as const
            ).map(([name, value, set], i) => (
              <Fragment key={name}>
                {i > 0 && <span className="text-muted-foreground">–</span>}
                <Input
                  type="date"
                  aria-label={t(`logs.${name}`)}
                  value={value}
                  min={day(365)}
                  max={day(0)}
                  onChange={(e) => set(e.target.value)}
                  style={{ colorScheme: mode }}
                  className="h-8 min-w-0 flex-1 sm:w-36 sm:flex-none"
                />
              </Fragment>
            ))}
          </div>
        )}
        <Choice
          label={t('logs.status')}
          options={STATUSES.map((s) => ({
            value: s,
            label: t(`logs.filter.${s}`),
          }))}
          value={status}
          onChange={setStatus}
        />
        <Button
          variant="outline"
          size="sm"
          className="sm:ml-auto"
          onClick={() => void load()}
          disabled={busy}
        >
          <RefreshCw className={cn('size-4', busy && 'animate-spin')} />
          {t('logs.refresh')}
        </Button>
      </div>

      {failed ? (
        <Card>
          <CardContent className="text-muted-foreground py-10 text-center text-sm">
            {t('logs.loadFailed')}
          </CardContent>
        </Card>
      ) : rows === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="text-primary size-6 animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-10 text-center text-sm">
            {t('logs.empty')}
          </CardContent>
        </Card>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card className="gap-0 overflow-hidden py-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-muted-foreground border-border border-b text-left text-xs">
                  <tr>
                    {(
                      [
                        'time',
                        'status',
                        'event',
                        'retries',
                        'endpoint',
                      ] as const
                    ).map((c) => (
                      <th key={c} className="px-3 py-2.5 font-medium">
                        {t(`logs.${c}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-border divide-y">
                  {rows.map((d) => (
                    <tr
                      key={d.id}
                      onClick={() => show(d.id)}
                      className={cn(
                        'hover:bg-muted/50 cursor-pointer',
                        d.id === selected?.id && 'bg-primary-soft'
                      )}
                    >
                      <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                        <button
                          type="button"
                          aria-pressed={d.id === selected?.id}
                          className="focus-visible:ring-ring rounded-sm outline-none focus-visible:ring-2"
                        >
                          {time(d.created_at)}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <Badge
                          className={cn(
                            'text-xs',
                            d.status === 'delivered'
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                              : d.status === 'failed'
                                ? 'border-red-500/30 bg-red-500/10 text-red-500'
                                : 'border-amber-500/30 bg-amber-500/10 text-amber-500'
                          )}
                        >
                          {outcome(d)}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {eventName(d.event)}
                        {d.is_test && (
                          <Badge className="border-border bg-muted text-muted-foreground ml-1.5 text-[10px]">
                            {t('logs.test')}
                          </Badge>
                        )}
                      </td>
                      <td className="text-muted-foreground px-3 py-2.5 tabular-nums">
                        {Math.max(0, d.attempts - 1)}
                      </td>
                      <td
                        className="text-muted-foreground max-w-40 truncate px-3 py-2.5 font-mono text-xs"
                        title={d.url}
                      >
                        {d.url}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={page}
              pageSize={pageSize}
              total={total}
              setPage={setPage}
              setPageSize={setPageSize}
              disabled={busy}
              className="border-border border-t px-3 py-2"
            />
          </Card>

          {selected && (
            <Card
              ref={details}
              className="order-first scroll-mt-4 gap-0 overflow-hidden py-0 xl:sticky xl:top-4 xl:order-none"
            >
              <div className="border-border flex items-center justify-between gap-2 border-b px-4 py-2">
                <span className="truncate font-mono text-xs font-medium">
                  {selected.event}
                </span>
                <div className="flex shrink-0 gap-1">
                  {!selected.is_test &&
                    selected.payload !== null &&
                    selected.status !== 'pending' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void resend(selected)}
                      >
                        <RotateCcw className="size-3.5" />
                        {t('logs.resend')}
                      </Button>
                    )}
                  {selected.payload !== null && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void copy(pretty(selected.payload!))}
                    >
                      <Copy className="size-3.5" />
                      {t('logs.copy')}
                    </Button>
                  )}
                </div>
              </div>
              <p className="text-muted-foreground px-4 py-3 text-xs">
                {explanation(selected)}
              </p>
              {selected.payload !== null && (
                <pre className="max-h-72 overflow-auto px-4 pb-3 font-mono text-xs leading-relaxed xl:max-h-[32rem]">
                  {pretty(selected.payload)}
                </pre>
              )}
            </Card>
          )}
        </div>
      )}
      <p className="text-muted-foreground text-xs">{t('logs.retention')}</p>
    </div>
  );
}

function Choice<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="border-border inline-flex flex-wrap rounded-lg border p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'focus-visible:ring-ring rounded-md px-2.5 py-1 text-xs outline-none focus-visible:ring-2',
            o.value === value
              ? 'bg-muted text-foreground font-medium'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
