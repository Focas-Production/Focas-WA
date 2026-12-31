'use client';

// How to start a chatbot through the public API, on Settings → API keys.
// The request is filled in with this site's address and a real chatbot id.
// Full reference: docs/public-api.md.

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface Chatbot {
  id: string;
  name: string;
  status: string;
}

const ERRORS = [
  ['unauthorized', 401],
  ['forbidden', 403],
  ['contact_not_found', 404],
  ['chatbot_not_active', 409],
  ['session_expired', 409],
  ['chatbot_running', 409],
  ['chatbot_failed', 502],
] as const;

const RESPONSE = `{
  "data": {
    "run_id": "…",
    "chatbot_id": "…",
    "contact_id": "…",
    "conversation_id": "…"
  }
}`;

const code = (chunks: React.ReactNode) => (
  <code className="text-foreground text-xs">{chunks}</code>
);

export function ChatbotApiGuide() {
  const t = useTranslations('Settings.apiKeys.chatbotGuide');
  const [chatbots, setChatbots] = useState<Chatbot[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [origin] = useState(() =>
    typeof window === 'undefined' ? '' : window.location.origin
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let active: Chatbot[] = [];
      try {
        const res = await fetch('/api/flows', { cache: 'no-store' });
        if (res.ok) {
          const { flows } = (await res.json()) as { flows: Chatbot[] };
          active = flows.filter((f) => f.status === 'active');
        }
      } catch {
        // The guide still works, with a placeholder instead of an id.
      }
      if (cancelled) return;
      setChatbots(active);
      setSelected(active[0]?.id ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const request = `curl -X POST ${origin}/api/v1/chatbots/${selected ?? 'CHATBOT_ID'}/trigger \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "to": "+919876543210", "replace_running": false }'`;
  const listRequest = `curl ${origin}/api/v1/chatbots \\
  -H "Authorization: Bearer YOUR_API_KEY"`;

  return (
    <Card>
      <CardContent className="space-y-5">
        <div>
          <h3 className="text-foreground text-sm font-medium">{t('title')}</h3>
          <p className="text-muted-foreground mt-1 text-sm">
            {t('description')}
          </p>
        </div>

        <ol className="text-muted-foreground list-decimal space-y-1.5 pl-5 text-sm">
          <li>{t.rich('stepKey', { code })}</li>
          <li>{t('stepChatbot')}</li>
          <li>{t.rich('stepSend', { code })}</li>
        </ol>

        {chatbots === null ? (
          <Loader2 className="text-muted-foreground size-4 animate-spin" />
        ) : chatbots.length > 0 ? (
          <div className="space-y-1.5">
            <Label htmlFor="guide-chatbot" className="text-muted-foreground">
              {t('chatbotLabel')}
            </Label>
            <Select
              items={chatbots.map((c) => ({ value: c.id, label: c.name }))}
              value={selected}
              onValueChange={(value) => setSelected(value)}
            >
              <SelectTrigger id="guide-chatbot" className="w-full sm:w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {chatbots.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            {t.rich('noActive', { code })}
          </p>
        )}

        <CodeBlock label={t('requestLabel')} text={request} copyable />

        <ul className="text-muted-foreground list-disc space-y-1.5 pl-5 text-sm">
          <li>{t.rich('fieldTo', { code })}</li>
          <li>{t.rich('fieldReplace', { code })}</li>
          <li>{t.rich('fieldRetry', { code })}</li>
        </ul>

        <p className="border-border bg-muted/50 text-foreground rounded-md border p-3 text-sm">
          {t.rich('windowNote', { code })}
        </p>

        <CodeBlock label={t('responseLabel')} text={RESPONSE} />

        <div className="space-y-2">
          <h4 className="text-muted-foreground text-xs font-medium">
            {t('errorsLabel')}
          </h4>
          <dl className="divide-border border-border divide-y rounded-md border">
            {ERRORS.map(([name, status]) => (
              <div
                key={name}
                className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:gap-4"
              >
                <dt className="text-foreground shrink-0 font-mono text-xs sm:w-52 sm:leading-5">
                  {status} {name}
                </dt>
                <dd className="text-muted-foreground text-sm">
                  {t.rich(`errors.${name}`, { code })}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <CodeBlock label={t('listLabel')} text={listRequest} copyable />
      </CardContent>
    </Card>
  );
}

function CodeBlock({
  label,
  text,
  copyable,
}: {
  label: string;
  text: string;
  copyable?: boolean;
}) {
  const t = useTranslations('Settings.apiKeys');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('chatbotGuide.copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          {label}
        </span>
        {copyable && (
          <Button type="button" variant="outline" size="sm" onClick={copy}>
            <Copy className="size-3.5" />
            {t('copy')}
          </Button>
        )}
      </div>
      <pre className="border-border bg-muted/50 text-foreground overflow-x-auto rounded-md border p-3 font-mono text-xs leading-relaxed">
        {text}
      </pre>
    </div>
  );
}
