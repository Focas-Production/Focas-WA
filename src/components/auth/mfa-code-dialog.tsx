'use client';

import { useTranslations } from 'next-intl';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { MfaVerify } from './mfa-verify';

/** Asks for a code before a sensitive change (password, email). */
export function MfaCodeDialog({
  open,
  onOpenChange,
  onVerified,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVerified: () => void | Promise<void>;
}) {
  const t = useTranslations('TwoFactor');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('confirmTitle')}</DialogTitle>
          <DialogDescription>{t('confirmDesc')}</DialogDescription>
        </DialogHeader>
        <MfaVerify onVerified={onVerified} />
      </DialogContent>
    </Dialog>
  );
}
