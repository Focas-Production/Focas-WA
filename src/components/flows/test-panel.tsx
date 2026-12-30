'use client';

/** Try the chatbot, unsaved edits included, without messaging anyone. */

import { useEffect, useRef, useState } from 'react';
import { FlaskConical, RotateCcw, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  replyToSimulation,
  startSimulation,
  type SimFlow,
  type SimItem,
  type SimState,
} from '@/lib/flows/simulate';
import { cn } from '@/lib/utils';
import { useFlowEditor } from './flow-editor-state';
import { summarizeNode } from './shared';
import { useStepOptions } from './step-options';

export function TestChatbot() {
  const t = useTranslations('Flows.test');
  const { state } = useFlowEditor();
  const { forms, customFields } = useStepOptions();
  const [sim, setSim] = useState<SimState | null>(null);
  const [flow, setFlow] = useState<SimFlow | null>(null);
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  // A test keeps the chatbot as it was when started, so editing it in
  // between can't leave the conversation at a step that's gone.
  const start = () => {
    const next: SimFlow = {
      nodes: state.nodes,
      entry: state.entry_node_id,
      policy: state.fallback_policy,
      contact: { name: t('sampleName'), phone: '+911234567890' },
      custom: Object.fromEntries(customFields.map((f) => [f.name, `[${f.name}]`])),
      forms: new Map(forms.map((f) => [f.id, f.questions])),
    };
    setFlow(next);
    setText('');
    setSim(startSimulation(next));
  };
  const reply = (r: { text: string; optionId?: string }) => {
    if (!flow || !sim || !r.text.trim()) return;
    setSim(replyToSimulation(flow, sim, r));
    setText('');
  };

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [sim]);

  return (
    <>
      <Button variant="outline" size="sm" onClick={start}>
        <FlaskConical className="h-3.5 w-3.5" />
        {t('button')}
      </Button>
      <Sheet open={sim !== null} onOpenChange={(open) => !open && setSim(null)}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 p-0 sm:max-w-md"
        >
          <SheetHeader className="border-border border-b">
            <SheetTitle>{t('title')}</SheetTitle>
            <SheetDescription>{t('description')}</SheetDescription>
          </SheetHeader>
          <div
            className="bg-muted/30 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4"
            role="log"
            aria-label={t('title')}
          >
            {sim?.items.map((item, i) => (
              <Bubble
                key={i}
                item={item}
                onPick={
                  sim.at !== null && i === sim.items.length - 1
                    ? (o) => reply({ text: o.title, optionId: o.id })
                    : undefined
                }
              />
            ))}
            <div ref={endRef} />
          </div>
          <form
            className="border-border flex items-center gap-2 border-t p-3"
            onSubmit={(e) => {
              e.preventDefault();
              reply({ text });
            }}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={start}
              aria-label={t('restart')}
              title={t('restart')}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={!sim?.at}
              placeholder={t(sim?.at ? 'placeholder' : 'finished')}
              aria-label={t('placeholder')}
              className="bg-muted flex-1"
            />
            <Button
              type="submit"
              size="sm"
              disabled={!sim?.at || !text.trim()}
              aria-label={t('send')}
            >
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}

function Bubble({
  item,
  onPick,
}: {
  item: SimItem;
  onPick?: (o: { id: string; title: string }) => void;
}) {
  const t = useTranslations('Flows.test');
  const tNode = useTranslations('Flows.builder.nodes');
  const tSummary = useTranslations('Flows.summary');
  const { names } = useStepOptions();

  if (item.kind === 'note') {
    const detail = item.node && summarizeNode(item.node, tSummary, names);
    return (
      <p className="text-muted-foreground bg-card border-border mx-auto max-w-[90%] rounded-full border px-3 py-1 text-center text-[11px]">
        {item.node
          ? `${tNode(`${item.node.node_type}.label`)}${detail ? `: ${detail}` : ''}${item.node.node_type === 'webhook' ? ` — ${t('notes.webhook')}` : ''}`
          : t(`notes.${item.note}`)}
      </p>
    );
  }
  const own = item.kind === 'customer';
  return (
    <div
      className={cn(
        'flex max-w-[85%] flex-col gap-1.5',
        own ? 'items-end self-end' : 'self-start'
      )}
    >
      <p
        className={cn(
          'rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap',
          own
            ? 'bg-primary text-primary-foreground rounded-br-sm'
            : 'bg-card text-foreground border-border rounded-bl-sm border'
        )}
      >
        {item.text || t('emptyMessage')}
      </p>
      {item.kind === 'bot' && item.link && (
        <span
          className="border-border bg-card text-primary rounded-lg border px-3 py-1.5 text-center text-sm font-medium"
          title={item.link.url}
        >
          {item.link.title}
        </span>
      )}
      {item.kind === 'bot' &&
        item.options?.map((o) => (
          <button
            key={o.id}
            type="button"
            disabled={!onPick}
            onClick={() => onPick?.(o)}
            className="border-border bg-card text-primary hover:bg-muted rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-60"
          >
            {o.title}
          </button>
        ))}
    </div>
  );
}
