'use client';

import Link from 'next/link';
import {
  Copy,
  Download,
  History,
  MoreHorizontal,
  Pencil,
  Trash2,
  Workflow,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface ChatbotRow {
  id: string;
  name: string;
  description: string | null;
  status: 'draft' | 'active' | 'archived';
  trigger_type: 'keyword' | 'first_inbound_message' | 'manual';
  trigger_config: { keywords?: string[] };
  created_at: string;
  updated_at: string;
}

export interface ChatbotStats {
  triggered: number;
  finished: number;
  steps_finished: number;
}

const STATUS_CLASS: Record<ChatbotRow['status'], string> = {
  draft: 'bg-muted text-muted-foreground',
  active: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  archived: 'bg-muted/50 text-muted-foreground',
};
const STATUS_KEY = {
  draft: 'statusDraft',
  active: 'statusActive',
  archived: 'statusArchived',
} as const;

interface ListProps {
  flows: ChatbotRow[];
  stats: Map<string, ChatbotStats>;
  canEdit: boolean;
  onDuplicate: (flow: ChatbotRow) => void;
  onDelete: (flow: ChatbotRow) => void;
}

/** Table on wide screens, one card per chatbot on narrow ones. */
export function ChatbotList({ flows, stats, ...actions }: ListProps) {
  const t = useTranslations('Flows.list');
  const format = useFormatter();
  const day = (iso: string) =>
    format.dateTime(new Date(iso), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  const numbers = (id: string) =>
    stats.get(id) ?? { triggered: 0, finished: 0, steps_finished: 0 };

  return (
    <>
      <div className="border-border bg-card hidden overflow-hidden rounded-xl border lg:block">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground border-border border-b text-left text-xs">
            <tr>
              <th className="px-4 py-3 font-medium">{t('colName')}</th>
              <th className="px-3 py-3 text-right font-medium">
                {t('colTriggered')}
              </th>
              <th className="px-3 py-3 text-right font-medium">
                {t('colSteps')}
              </th>
              <th className="px-3 py-3 text-right font-medium">
                {t('colFinished')}
              </th>
              <th className="px-3 py-3 font-medium">{t('colCreated')}</th>
              <th className="px-3 py-3 font-medium">{t('colUpdated')}</th>
              <th className="w-12 px-3 py-3">
                <span className="sr-only">{t('edit')}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {flows.map((flow) => {
              const n = numbers(flow.id);
              return (
                <tr key={flow.id} className="hover:bg-muted/40">
                  <td className="max-w-0 px-4 py-3" style={{ width: '40%' }}>
                    <NameCell flow={flow} />
                  </td>
                  {[n.triggered, n.steps_finished, n.finished].map((v, i) => (
                    <td key={i} className="px-3 py-3 text-right tabular-nums">
                      {format.number(v)}
                    </td>
                  ))}
                  <td className="text-muted-foreground px-3 py-3 whitespace-nowrap">
                    {day(flow.created_at)}
                  </td>
                  <td className="text-muted-foreground px-3 py-3 whitespace-nowrap">
                    {day(flow.updated_at)}
                  </td>
                  <td className="px-3 py-3">
                    <RowMenu flow={flow} {...actions} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden">
        {flows.map((flow) => {
          const n = numbers(flow.id);
          return (
            <li
              key={flow.id}
              className="border-border bg-card rounded-xl border p-4"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <NameCell flow={flow} />
                </div>
                <RowMenu flow={flow} {...actions} />
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                {(
                  [
                    ['colTriggered', n.triggered],
                    ['colSteps', n.steps_finished],
                    ['colFinished', n.finished],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="bg-muted/50 rounded-lg px-2 py-1.5">
                    <dt className="text-muted-foreground text-[11px]">
                      {t(label)}
                    </dt>
                    <dd className="text-sm font-semibold tabular-nums">
                      {format.number(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function NameCell({ flow }: { flow: ChatbotRow }) {
  const t = useTranslations('Flows.list');
  const keywords = flow.trigger_config?.keywords ?? [];
  const trigger =
    flow.trigger_type === 'keyword'
      ? keywords.length
        ? t('triggerKeyword', { keywords: keywords.join(', ') })
        : t('triggerKeywordNone')
      : t(
          flow.trigger_type === 'first_inbound_message'
            ? 'triggerFirstInbound'
            : 'triggerManual'
        );
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="bg-primary-soft text-primary hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg sm:flex">
        <Workflow className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href={`/flows/${flow.id}`}
            className="hover:text-primary truncate font-medium"
          >
            {flow.name}
          </Link>
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
              STATUS_CLASS[flow.status]
            )}
          >
            {t(STATUS_KEY[flow.status])}
          </span>
        </div>
        <p className="text-muted-foreground truncate text-xs">
          {flow.description || trigger}
        </p>
      </div>
    </div>
  );
}

function RowMenu({
  flow,
  canEdit,
  onDuplicate,
  onDelete,
}: Omit<ListProps, 'flows' | 'stats'> & { flow: ChatbotRow }) {
  const t = useTranslations('Flows.list');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('more', { name: flow.name })}
        className="hover:bg-muted text-muted-foreground flex h-8 w-8 items-center justify-center rounded-md"
      >
        <MoreHorizontal className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem render={<Link href={`/flows/${flow.id}`} />}>
          <Pencil className="h-4 w-4" />
          {t('edit')}
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href={`/flows/${flow.id}/runs`} />}>
          <History className="h-4 w-4" />
          {t('logs')}
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<a href={`/api/flows/${flow.id}/export`} download />}
        >
          <Download className="h-4 w-4" />
          {t('export')}
        </DropdownMenuItem>
        {canEdit && (
          <>
            <DropdownMenuItem onClick={() => onDuplicate(flow)}>
              <Copy className="h-4 w-4" />
              {t('duplicate')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => onDelete(flow)}
            >
              <Trash2 className="h-4 w-4" />
              {t('delete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
