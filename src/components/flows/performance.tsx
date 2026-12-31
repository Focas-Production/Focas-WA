'use client';

/** "Show performance": how many customers reached, answered or got stuck at
 *  each step, drawn on the step cards. */

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from 'react';
import { ChartColumn, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

interface StepStats {
  reached: number;
  replied: number;
  failed: number;
}

const Ctx = createContext<{
  stats: Map<string, StepStats> | null;
  loading: boolean;
  toggle: () => void;
}>({ stats: null, loading: false, toggle: () => {} });

export function PerformanceProvider({
  flowId,
  children,
}: {
  flowId: string;
  children: ReactNode;
}) {
  const t = useTranslations('Flows.performance');
  const [stats, setStats] = useState<Map<string, StepStats> | null>(null);
  const [loading, setLoading] = useState(false);

  const toggle = useCallback(async () => {
    if (stats) return setStats(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/flows/${flowId}/stats`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(String(res.status));
      const { steps } = (await res.json()) as {
        steps: (StepStats & { node_key: string })[];
      };
      setStats(new Map(steps.map((s) => [s.node_key, s])));
    } catch {
      toast.error(t('loadError'));
    } finally {
      setLoading(false);
    }
  }, [flowId, stats, t]);

  return (
    <Ctx.Provider value={{ stats, loading, toggle: () => void toggle() }}>
      {children}
    </Ctx.Provider>
  );
}

export function PerformanceToggle() {
  const t = useTranslations('Flows.performance');
  const { stats, loading, toggle } = useContext(Ctx);
  const Icon = loading ? Loader2 : ChartColumn;
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={loading}
      aria-pressed={stats !== null}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors',
        stats
          ? 'border-primary bg-primary-soft text-primary'
          : 'border-border bg-card text-foreground hover:bg-muted'
      )}
    >
      <Icon className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
      {t('toggle')}
    </button>
  );
}

export function StepPerformance({ nodeKey }: { nodeKey: string }) {
  const t = useTranslations('Flows.performance');
  const { stats } = useContext(Ctx);
  if (!stats) return null;
  const s = stats.get(nodeKey) ?? { reached: 0, replied: 0, failed: 0 };
  return (
    <div className="border-border text-muted-foreground mt-2 flex flex-wrap gap-x-3 gap-y-0.5 border-t pt-2 text-[11px]">
      <span>
        <b className="text-foreground">{s.reached}</b> {t('reached')}
      </span>
      {s.replied > 0 && (
        <span>
          <b className="text-foreground">{s.replied}</b> {t('replied')}
        </span>
      )}
      {s.failed > 0 && (
        <span className="text-destructive">
          <b>{s.failed}</b> {t('failed')}
        </span>
      )}
    </div>
  );
}
