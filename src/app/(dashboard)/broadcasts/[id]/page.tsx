'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { selectAll } from '@/lib/supabase/select-all';
import { Broadcast, BroadcastRecipient, RecipientStatus } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ArrowLeft,
  Loader2,
  Users,
  Send,
  CheckCheck,
  Eye,
  AlertCircle,
  MessageCircle,
  Filter,
  Download,
  ChevronDown,
  Trash2,
  CalendarClock,
  CircleStop,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getBroadcastStatus,
  getRecipientStatus,
} from '@/lib/broadcast-status';
import { useTranslations } from 'next-intl';
import { FailureReason } from '@/components/failure-reason';
import { Pagination } from '@/components/ui/pagination';
import { PageLoading } from '@/components/ui/page-loading';
import { usePagedList } from '@/hooks/use-pagination';
import { useSenders } from '@/hooks/use-senders';
import { toCsv, downloadBlob } from '@/lib/csv';

interface StatCardProps {
  label: string;
  value: number;
  total: number;
  icon: React.ReactNode;
  color: string;
}

function StatCard({ label, value, total, icon, color }: StatCardProps) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${color}`}>
          {icon}
        </div>
        <span className="text-xs text-muted-foreground">{pct}%</span>
      </div>
      <p className="mt-3 text-xl leading-8 font-semibold tracking-tight text-foreground sm:text-2xl">{value.toLocaleString()}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

interface FunnelStep {
  label: string;
  value: number;
  color: string;
}

/**
 * Pure-CSS funnel chart: decreasing-width rounded bars.
 * Width is relative to the largest step (typically Sent) so we
 * always render a full bar at the top and proportional tails.
 */
function FunnelChart({ steps }: { steps: FunnelStep[] }) {
  const max = Math.max(...steps.map((s) => s.value), 1);
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <h3 className="mb-4 text-sm font-medium text-foreground">Funnel</h3>
      <div className="space-y-2">
        {steps.map((step) => {
          const pctOfMax = Math.max(5, Math.round((step.value / max) * 100));
          const pctOfSent =
            steps[0].value > 0
              ? Math.round((step.value / steps[0].value) * 100)
              : 0;
          return (
            <div key={step.label} className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-xs text-muted-foreground">
                {step.label}
              </span>
              <div className="relative h-7 flex-1 rounded-full bg-muted">
                <div
                  className={`h-7 rounded-full ${step.color} transition-[width] duration-500`}
                  style={{ width: `${pctOfMax}%` }}
                />
                <span className="absolute inset-0 flex items-center px-3 text-xs font-medium text-foreground">
                  {step.value.toLocaleString()}
                  <span className="ml-2 text-muted-foreground/80">
                    ({pctOfSent}%)
                  </span>
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const RECIPIENT_STATUSES: readonly RecipientStatus[] = [
  'pending',
  'sent',
  'delivered',
  'read',
  'replied',
  'failed',
];

/** Campaign counts refresh this often while it's scheduled or sending. */
const LIVE_POLL_MS = 3000;
/** …and the (heavier) recipient table every Nth poll. */
const RECIPIENT_REFRESH_EVERY = 5;


export default function BroadcastDetailPage() {
  const params = useParams();
  const router = useRouter();
  const t = useTranslations('Broadcasts.detail');
  const tStatus = useTranslations('Broadcasts.status');
  const broadcastId = params.id as string;
  const { senderOf } = useSenders();

  const [broadcast, setBroadcast] = useState<Broadcast | null>(null);
  const [recipients, setRecipients] = useState<BroadcastRecipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<RecipientStatus | 'all'>(
    'all',
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [stopping, setStopping] = useState(false);

  // Paged: a plain select stops at PostgREST's 1,000-row cap, which
  // hid most of a large campaign's recipients.
  const loadRecipients = useCallback(async () => {
    const supabase = createClient();
    const recs = await selectAll<BroadcastRecipient>((from, to) =>
      supabase
        .from('broadcast_recipients')
        .select('*, contact:contacts(*)')
        .eq('broadcast_id', broadcastId)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to),
    );
    setRecipients(recs);
  }, [broadcastId]);

  const loadBroadcast = useCallback(async () => {
    const supabase = createClient();
    const { data, error: bcError } = await supabase
      .from('broadcasts')
      .select('*')
      .eq('id', broadcastId)
      .single();
    if (bcError) throw bcError;
    setBroadcast(data);
    return data as Broadcast;
  }, [broadcastId]);

  useEffect(() => {
    async function fetchData() {
      try {
        await loadBroadcast();
        await loadRecipients();
      } catch (err) {
        setError(err instanceof Error ? err.message : t('notFound'));
      } finally {
        setLoading(false);
      }
    }

    fetchData();
  }, [loadBroadcast, loadRecipients]);

  // Sending happens server-side; follow it live while it runs, then
  // take one final recipient snapshot when it finishes.
  const isLive = broadcast?.status === 'sending' || broadcast?.status === 'scheduled';
  useEffect(() => {
    if (!isLive) return;
    let tick = 0;
    const timer = setInterval(async () => {
      tick++;
      try {
        const latest = await loadBroadcast();
        const stillLive = latest.status === 'sending' || latest.status === 'scheduled';
        if (!stillLive || tick % RECIPIENT_REFRESH_EVERY === 0) await loadRecipients();
      } catch {
        // transient — the next tick retries
      }
    }, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [isLive, loadBroadcast, loadRecipients]);

  const filteredRecipients = useMemo(
    () =>
      statusFilter === 'all'
        ? recipients
        : recipients.filter((r) => r.status === statusFilter),
    [recipients, statusFilter],
  );
  const { shown, pager } = usePagedList(
    'broadcast-recipients',
    filteredRecipients,
    statusFilter,
  );

  function handleExport() {
    if (!broadcast) return;
    const header = [
      t('table.contact'),
      t('table.phone'),
      t('table.bsuid'),
      t('table.status'),
      t('table.sent'),
      t('table.delivered'),
      t('table.read'),
      t('table.failureReason'),
    ];
    const rows = recipients.map((r) => [
      r.contact?.name ?? '',
      r.contact?.phone ?? '',
      r.contact?.wa_user_id ?? '',
      r.status,
      r.sent_at ?? '',
      r.delivered_at ?? '',
      r.read_at ?? '',
      r.error_message ?? '',
    ]);
    const csv = toCsv([header, ...rows]);
    const safeName = broadcast.name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
    downloadBlob(`broadcast-${safeName}-${broadcastId.slice(0, 8)}.csv`, csv);
  }

  /**
   * Cancel a scheduled broadcast before the cron picks it up: flip
   * pending recipients to failed/"Cancelled", mark the broadcast
   * cancelled, then settle the campaign's wallet debit — the settle
   * refunds every never-sent recipient in one ledger row.
   */
  async function handleCancelSchedule() {
    setCancelling(true);
    try {
      // Server-side so the refund is retried if it fails (see the
      // cancel route). 409 = the engine claimed it first.
      const res = await fetch(`/api/broadcasts/${broadcastId}/cancel`, {
        method: 'POST',
      }).catch(() => null);
      if (!res?.ok) {
        if (res?.status === 409) {
          toast.error(t('toastCancelTooLate'));
        } else {
          const data = await res?.json().catch(() => null);
          toast.error(t('toastStopFailed', { error: data?.error ?? 'network error' }));
        }
        await loadBroadcast().catch(() => {});
        return;
      }
      toast.success(t('toastCancelled'));
      setBroadcast((prev) => (prev ? { ...prev, status: 'cancelled' } : prev));
      setRecipients((prev) =>
        prev.map((r) =>
          r.status === 'pending'
            ? { ...r, status: 'failed', error_message: 'Cancelled' }
            : r,
        ),
      );
    } finally {
      setCancelling(false);
    }
  }

  /**
   * Stop a campaign mid-send. The server stops handing out recipients
   * immediately; messages already in flight finish, and the unsent
   * remainder is refunded once the engine winds down (~5 s) — hence
   * the delayed refresh.
   */
  async function handleStop() {
    setStopping(true);
    try {
      const res = await fetch(`/api/broadcasts/${broadcastId}/cancel`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(t('toastStopFailed', { error: data?.error ?? res.statusText }));
        return;
      }
      toast.success(t('toastStopped'));
      setBroadcast((prev) => (prev ? { ...prev, status: 'cancelled' } : prev));
      setTimeout(() => {
        loadBroadcast()
          .then(() => loadRecipients())
          .catch(() => {});
      }, 6000);
    } finally {
      setStopping(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    const supabase = createClient();
    // Decide on the row as it is NOW, not as last rendered: a campaign
    // just stopped is still winding down (in-flight sends landing, its
    // refund pending) while it holds the engine lease. Deleting then
    // would drop the row the refund is computed from.
    const { data: current } = await supabase
      .from('broadcasts')
      .select('status, locked_until')
      .eq('id', broadcastId)
      .maybeSingle();
    if (current?.locked_until) {
      setDeleting(false);
      toast.error(t('toastStillStopping'));
      return;
    }
    const status = current?.status ?? broadcast?.status;
    // A scheduled broadcast holds a prepaid campaign debit, and the
    // settle reads the broadcasts row — once the row is deleted the
    // refund can never be issued. So cancel + settle BEFORE deleting,
    // and keep the row if the settle can't be confirmed. 'cancelled'
    // is included so a retry after a failed settle still refunds
    // (settle is idempotent per campaign — no double refund).
    if (status === 'scheduled' || status === 'cancelled') {
      if (status === 'scheduled') {
        // Guarded flip — if the cron claimed it in the meantime
        // (scheduled → sending), this matches 0 rows and we bail.
        const { data: claimed } = await supabase
          .from('broadcasts')
          .update({ status: 'cancelled' })
          .eq('id', broadcastId)
          .eq('status', 'scheduled')
          .select('id')
          .maybeSingle();
        if (!claimed) {
          setDeleting(false);
          toast.error(t('toastCancelTooLate'));
          return;
        }
      }
      // Never-claimed rows only: a claimed one was handed to Meta.
      await supabase
        .from('broadcast_recipients')
        .update({ status: 'failed', error_message: 'Cancelled' })
        .eq('broadcast_id', broadcastId)
        .eq('status', 'pending')
        .is('attempted_at', null);
      const settled = await fetch('/api/wallet/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ broadcast_id: broadcastId, action: 'settle' }),
      }).catch(() => null);
      if (!settled?.ok) {
        setDeleting(false);
        setBroadcast((prev) => (prev ? { ...prev, status: 'cancelled' } : prev));
        toast.error(t('toastFailedDelete', { error: 'wallet refund failed — broadcast kept, try again' }));
        return;
      }
    }
    // broadcast_recipients cascades on broadcasts.id (migration 001), so a
    // single delete is sufficient — the aggregate trigger in migration 003
    // is defined on broadcast_recipients but fires only on its own row
    // changes, not on a cascaded drop of the parent row.
    const { error: delErr } = await supabase
      .from('broadcasts')
      .delete()
      .eq('id', broadcastId);
    setDeleting(false);
    if (delErr) {
      toast.error(t('toastFailedDelete', { error: delErr.message }));
      return;
    }
    toast.success(t('toastDeleted'));
    router.push('/broadcasts');
  }

  if (loading) {
    return (
      <PageLoading />
    );
  }

  if (error || !broadcast) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-destructive">{error ?? t('notFound')}</p>
        <Button variant="outline" onClick={() => router.push('/broadcasts')}>
          {t('backToBroadcasts')}
        </Button>
      </div>
    );
  }

  const status = getBroadcastStatus(broadcast.status);
  const sender = senderOf(broadcast);

  const funnelSteps: FunnelStep[] = [
    { label: t('stats.sent'), value: broadcast.sent_count, color: 'bg-primary' },
    { label: t('stats.delivered'), value: broadcast.delivered_count, color: 'bg-teal-500' },
    { label: t('stats.read'), value: broadcast.read_count, color: 'bg-info' },
    { label: t('stats.replied'), value: broadcast.replied_count, color: 'bg-indigo-500' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-4">
          <Button
            variant="outline"
            size="icon"
            onClick={() => router.push('/broadcasts')}
            className="border-border"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-foreground">{broadcast.name}</h1>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${status.classes}`}
              >
                {tStatus(status.label)}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
              <span>{t('template', { name: broadcast.template_name })}</span>
              <span>-</span>
              <span>
                {t('createdAt', { date: new Date(broadcast.created_at).toLocaleDateString() })}
              </span>
              {sender && (
                <>
                  <span>-</span>
                  <span>{t('sentBy', { name: sender })}</span>
                </>
              )}
              {broadcast.status === 'scheduled' && broadcast.scheduled_at && (
                <>
                  <span>-</span>
                  <span className="inline-flex items-center gap-1 text-info">
                    <CalendarClock className="h-3.5 w-3.5" />
                    {t('scheduledFor', {
                      when: new Date(broadcast.scheduled_at).toLocaleString(),
                    })}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Delete — inline-confirm pattern matches the pipeline-settings
            "Delete Pipeline" flow. Mid-send broadcasts can't be deleted
            because orphaning in-flight Meta messages would leave the
            funnel inconsistent. */}
        {broadcast.status === 'scheduled' && !confirmDelete && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleCancelSchedule}
            disabled={cancelling}
            className="border-border bg-transparent text-muted-foreground hover:bg-muted disabled:opacity-50"
          >
            {cancelling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CalendarClock className="h-3.5 w-3.5" />
            )}
            {t('cancelSchedule')}
          </Button>
        )}
        {/* Only engine-run campaigns (they hold a lease) can stop
            mid-send; API/legacy sends would keep going regardless. */}
        {broadcast.status === 'sending' && broadcast.locked_until && !confirmDelete && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleStop}
            disabled={stopping}
            className="border-destructive/30 bg-transparent text-destructive hover:bg-destructive/10 disabled:opacity-50"
          >
            {stopping ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CircleStop className="h-3.5 w-3.5" />
            )}
            {stopping ? t('stopping') : t('stopSending')}
          </Button>
        )}
        {confirmDelete ? (
          <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-sm">
            <span className="text-destructive">{t('deletePrompt')}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmDelete(false)}
              disabled={deleting}
              className="h-7 border-border bg-transparent text-muted-foreground hover:bg-muted"
            >
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              onClick={handleDelete}
              disabled={deleting}
              className="h-7 bg-destructive text-white hover:bg-destructive/90 disabled:opacity-50"
            >
              {deleting ? t('deleting') : t('confirm')}
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={broadcast.status === 'sending'}
            onClick={() => setConfirmDelete(true)}
            title={
              broadcast.status === 'sending'
                ? t('cannotDeleteSending')
                : t('deleteHover')
            }
            className="border-destructive/30 bg-transparent text-destructive hover:bg-destructive/10 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t('delete')}
          </Button>
        )}
      </div>

      {broadcast.status === 'sending' && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="inline-flex items-center gap-2 text-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              {t('sendingProgress', {
                done: (broadcast.sent_count + broadcast.failed_count).toLocaleString(),
                total: broadcast.total_recipients.toLocaleString(),
              })}
            </span>
            <span className="text-xs text-muted-foreground">{t('sendingHint')}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-2 rounded-full bg-primary transition-[width] duration-500"
              style={{
                width: `${
                  broadcast.total_recipients > 0
                    ? Math.min(
                        100,
                        Math.round(
                          ((broadcast.sent_count + broadcast.failed_count) /
                            broadcast.total_recipients) *
                            100,
                        ),
                      )
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Stats — 6 cards: Total / Sent / Delivered / Read / Replied / Failed */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label={t('stats.totalRecipients')}
          value={broadcast.total_recipients}
          total={broadcast.total_recipients}
          icon={<Users className="h-4 w-4" />}
          color="bg-muted text-muted-foreground"
        />
        <StatCard
          label={t('stats.sent')}
          value={broadcast.sent_count}
          total={broadcast.total_recipients}
          icon={<Send className="h-4 w-4" />}
          color="bg-primary/10 text-primary"
        />
        <StatCard
          label={t('stats.delivered')}
          value={broadcast.delivered_count}
          total={broadcast.total_recipients}
          icon={<CheckCheck className="h-4 w-4" />}
          color="bg-teal-500/10 text-teal-600 dark:text-teal-400"
        />
        <StatCard
          label={t('stats.read')}
          value={broadcast.read_count}
          total={broadcast.total_recipients}
          icon={<Eye className="h-4 w-4" />}
          color="bg-info/10 text-info"
        />
        <StatCard
          label={t('stats.replied')}
          value={broadcast.replied_count}
          total={broadcast.total_recipients}
          icon={<MessageCircle className="h-4 w-4" />}
          color="bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
        />
        <StatCard
          label={t('stats.failed')}
          value={broadcast.failed_count}
          total={broadcast.total_recipients}
          icon={<AlertCircle className="h-4 w-4" />}
          color="bg-destructive/10 text-destructive"
        />
      </div>

      <FunnelChart steps={funnelSteps} />

      {/* Recipients Table */}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="text-sm font-medium text-foreground">
            {statusFilter !== 'all'
              ? t('recipientsHeader', { filtered: filteredRecipients.length, total: recipients.length })
              : t('recipientsHeaderAll', { total: recipients.length })}
          </h2>
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-border text-muted-foreground hover:bg-muted"
                  />
                }
              >
                <Filter className="h-3.5 w-3.5" />
                {statusFilter === 'all'
                  ? t('allStatuses')
                  : tStatus(getRecipientStatus(statusFilter).label)}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="border-border bg-popover">
                <DropdownMenuItem
                  onClick={() => setStatusFilter('all')}
                  className={
                    statusFilter === 'all' ? 'text-primary' : 'text-popover-foreground'
                  }
                >
                  {t('allStatuses')}
                </DropdownMenuItem>
                {RECIPIENT_STATUSES.map((s) => (
                  <DropdownMenuItem
                    key={s}
                    onClick={() => setStatusFilter(s)}
                    className={
                      statusFilter === s
                        ? 'text-primary'
                        : 'text-popover-foreground'
                    }
                  >
                    {tStatus(getRecipientStatus(s).label)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              variant="outline"
              size="sm"
              onClick={handleExport}
              disabled={recipients.length === 0}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              <Download className="h-3.5 w-3.5" />
              {t('exportCsv')}
            </Button>
          </div>
        </div>

        {filteredRecipients.length === 0 ? (
          <div className="flex h-32 items-center justify-center">
            <p className="text-sm text-muted-foreground">
              {recipients.length === 0
                ? t('noRecipients')
                : t('noRecipientsFilter')}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border hover:bg-transparent">
                  <TableHead className="text-muted-foreground">{t('table.contact')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.phone')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.bsuid')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.status')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.failureReason')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.sent')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.delivered')}</TableHead>
                  <TableHead className="text-muted-foreground">{t('table.read')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((recipient) => {
                  const rStatus = getRecipientStatus(recipient.status);
                  return (
                    <TableRow key={recipient.id} className="border-border">
                      <TableCell className="font-medium text-foreground">
                        {recipient.contact?.name ?? 'Unknown'}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {recipient.contact?.phone || '-'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {recipient.contact?.wa_user_id || '-'}
                      </TableCell>
                      <TableCell>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${rStatus.classes}`}
                        >
                          {tStatus(rStatus.label)}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs whitespace-normal">
                        {recipient.error_message ? (
                          <p className="min-w-56 text-destructive">
                            <FailureReason error={recipient.error_message} />
                          </p>
                        ) : (
                          '-'
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {recipient.sent_at
                          ? new Date(recipient.sent_at).toLocaleString()
                          : '-'}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {recipient.delivered_at
                          ? new Date(recipient.delivered_at).toLocaleString()
                          : '-'}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {recipient.read_at
                          ? new Date(recipient.read_at).toLocaleString()
                          : '-'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        <Pagination {...pager} className="border-t border-border px-4 py-3" />
      </div>
    </div>
  );
}
