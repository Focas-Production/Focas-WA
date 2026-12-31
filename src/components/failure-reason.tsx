'use client';

import { useTranslations } from 'next-intl';

import { explainedCode } from '@/lib/whatsapp/failure-reason';

/** Why a message failed, in plain words; WhatsApp's own text on hover. */
export function FailureReason({ error }: { error: string }) {
  const t = useTranslations('FailureReasons');
  const code = explainedCode(error);
  return code ? <span title={error}>{t(code)}</span> : <>{error}</>;
}
