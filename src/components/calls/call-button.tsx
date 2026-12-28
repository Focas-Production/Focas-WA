'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Phone } from 'lucide-react';
import { toast } from 'sonner';

import { useCalling, type CallContact } from '@/components/calls/call-provider';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import type { CallPermissionState } from '@/lib/calls/permission';

const PERMISSION_URL = '/api/whatsapp/calls/permission';

async function readJson(res: Response) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? 'Request failed');
  return body;
}

/**
 * Calls the customer if they've allowed it, otherwise offers to ask them.
 * Renders nothing when calling is off or the number is coexistence.
 */
export function CallButton({ contact }: { contact: CallContact }) {
  const t = useTranslations('Calls');
  const { enabled, startCall } = useCalling();
  const { canSendMessages } = useAuth();
  const [checking, setChecking] = useState(false);
  // The contact is kept with the answer: the thread may move on meanwhile.
  const [ask, setAsk] = useState<{ contact: CallContact; state: CallPermissionState } | null>(
    null,
  );

  if (!enabled || !canSendMessages) return null;

  const onClick = async () => {
    setChecking(true);
    try {
      const state: CallPermissionState = await fetch(
        `${PERMISSION_URL}?contact_id=${contact.id}`,
        { cache: 'no-store' },
      ).then(readJson);
      if (state.canCall) startCall(contact);
      else setAsk({ contact, state });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('actionFailed'));
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={onClick}
        disabled={checking}
        aria-label={t('call')}
        title={t('call')}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-emerald-600 transition-colors hover:bg-muted disabled:opacity-60 dark:text-emerald-400"
      >
        {checking ? <Loader2 className="size-4 animate-spin" /> : <Phone className="size-4" />}
      </button>
      {ask ? <PermissionDialog {...ask} onClose={() => setAsk(null)} /> : null}
    </>
  );
}

function PermissionDialog({
  contact,
  state,
  onClose,
}: {
  contact: CallContact;
  state: CallPermissionState;
  onClose: () => void;
}) {
  const t = useTranslations('Calls.permission');
  const [body, setBody] = useState(t('defaultMessage'));
  const [sending, setSending] = useState(false);

  const blocked =
    state.status !== 'no_permission'
      ? t('callLimit')
      : !state.canRequest
        ? t('limit')
        : state.requestVia === 'unavailable'
          ? t('unavailable')
          : null;

  const send = async () => {
    setSending(true);
    try {
      await fetch(PERMISSION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contact_id: contact.id, body }),
      }).then(readJson);
      toast.success(t('sent'));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('title', { name: contact.name })}</DialogTitle>
          <DialogDescription>{blocked ?? t('intro')}</DialogDescription>
        </DialogHeader>
        {!blocked && state.requestVia === 'template' ? (
          <p className="text-xs text-muted-foreground">{t('viaTemplate')}</p>
        ) : null}
        {!blocked && state.requestVia === 'message' ? (
          <Textarea
            aria-label={t('message')}
            value={body}
            maxLength={1024}
            rows={4}
            onChange={(e) => setBody(e.target.value)}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('close')}
          </Button>
          {!blocked ? (
            <Button
              onClick={send}
              disabled={sending || (state.requestVia === 'message' && !body.trim())}
            >
              {sending ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('send')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
