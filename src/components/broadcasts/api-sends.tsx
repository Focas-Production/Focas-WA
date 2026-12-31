'use client';

// Broadcasts → API sends: template messages requested through the public API,
// how each one ended, and which API key sent it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, RefreshCw } from 'lucide-react';

import { FailureReason } from '@/components/failure-reason';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePagination } from '@/hooks/use-pagination';
import { useSenders } from '@/hooks/use-senders';
import { getRecipientStatus } from '@/lib/broadcast-status';
import { cn } from '@/lib/utils';

interface ApiSend {
  id: string;
  api_key_id: string | null;
  template_name: string | null;
  created_at: string;
  status: string;
  error: string | null;
  message_text: string | null;
  contact_name: string | null;
  phone: string | null;
  bsuid: string | null;
}

const ALL = 'all';
const STATUSES = ['sent', 'delivered', 'read', 'failed'] as const;
const COLUMNS = [
  'contact',
  'phone',
  'bsuid',
  'template',
  'status',
  'failureReason',
  'sentBy',
  'time',
] as const;

export function ApiSends() {
  const t = useTranslations('Broadcasts.apiSends');
  const tStatus = useTranslations('Broadcasts.status');
  const locale = useLocale();
  const { apiKeys, keyName } = useSenders();
  const [status, setStatus] = useState<string>(ALL);
  const [apiKey, setApiKey] = useState<string>(ALL);
  const [rows, setRows] = useState<ApiSend[] | null>(null);
  const [total, setTotal] = useState(0);
  const { page, pageSize, setPage, setPageSize } = usePagination('api-sends', [
    status,
    apiKey,
  ]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only the newest request may fill the table.
  const request = useRef(0);

  const load = useCallback(
    async () => {
      const mine = ++request.current;
      setBusy(true);
      const query = new URLSearchParams({
        page: String(page),
        limit: String(pageSize),
      });
      if (status !== ALL) query.set('status', status);
      if (apiKey !== ALL) query.set('api_key_id', apiKey);
      try {
        const res = await fetch(`/api/account/api-sends?${query}`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          sends: ApiSend[];
          total: number;
        };
        if (mine !== request.current) return;
        // The rows of this page are gone since.
        if (data.sends.length === 0 && page > 0) {
          setPage(page - 1);
          return;
        }
        setRows(data.sends);
        setTotal(data.total);
        setFailed(false);
      } catch {
        if (mine !== request.current) return;
        setFailed(true);
      } finally {
        if (mine === request.current) setBusy(false);
      }
    },
    [status, apiKey, page, pageSize, setPage]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const statusOptions = [
    { value: ALL, label: t('allStatuses') },
    ...STATUSES.map((s) => ({ value: s, label: tStatus(s) })),
  ];
  const keyOptions = [
    { value: ALL, label: t('allKeys') },
    ...apiKeys.map((k) => ({ value: k.id, label: k.name })),
  ];
  const filtered = status !== ALL || apiKey !== ALL;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Filter
          label={t('status')}
          options={statusOptions}
          value={status}
          onChange={setStatus}
        />
        <Filter
          label={t('sentBy')}
          options={keyOptions}
          value={apiKey}
          onChange={setApiKey}
        />
        <Button
          variant="outline"
          size="sm"
          className="sm:ml-auto"
          onClick={() => void load()}
          disabled={busy}
        >
          <RefreshCw className={cn('size-4', busy && 'animate-spin')} />
          {t('refresh')}
        </Button>
      </div>

      {failed || rows?.length === 0 ? (
        <div className="border-border bg-card text-muted-foreground rounded-xl border px-4 py-12 text-center text-sm">
          {failed ? t('loadFailed') : filtered ? t('noMatch') : t('empty')}
        </div>
      ) : rows === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="text-primary size-6 animate-spin" />
        </div>
      ) : (
        <div className="border-border bg-card overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                {COLUMNS.map((c) => (
                  <TableHead key={c} className="text-muted-foreground">
                    {t(c)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => {
                const badge = getRecipientStatus(s.status);
                return (
                  <TableRow key={s.id} className="border-border">
                    <TableCell className="text-foreground max-w-48 truncate font-medium">
                      {s.contact_name || '-'}
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      {s.phone || '-'}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">
                      {s.bsuid || '-'}
                    </TableCell>
                    <TableCell>
                      {s.message_text ? (
                        <Popover>
                          <PopoverTrigger
                            title={t('showMessage')}
                            className="text-foreground focus-visible:ring-ring rounded-sm underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-2"
                          >
                            {s.template_name || '-'}
                          </PopoverTrigger>
                          <PopoverContent className="max-h-80 w-80 overflow-y-auto text-sm break-words whitespace-pre-wrap">
                            {s.message_text}
                          </PopoverContent>
                        </Popover>
                      ) : (
                        s.template_name || '-'
                      )}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${badge.classes}`}
                      >
                        {tStatus(badge.label)}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs whitespace-normal">
                      {s.status === 'failed' ? (
                        <p className="min-w-56 text-destructive">
                          {s.error ? (
                            <FailureReason error={s.error} />
                          ) : (
                            t('noReason')
                          )}
                        </p>
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {keyName(s.api_key_id) ?? '-'}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {new Date(s.created_at).toLocaleString(locale, {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {!failed && (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          setPage={setPage}
          setPageSize={setPageSize}
          disabled={busy}
        />
      )}
      <p className="text-muted-foreground text-xs">{t('retention')}</p>
    </div>
  );
}

function Filter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={options}
      value={value}
      onValueChange={(v) => onChange(v ?? ALL)}
    >
      <SelectTrigger className="w-full sm:w-48" aria-label={label}>
        <SelectValue className="truncate" />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
