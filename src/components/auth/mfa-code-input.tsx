'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTranslations } from 'next-intl';

export const MFA_CODE_LENGTH = 6;

/** Six-digit authenticator code field; ignores spaces and other non-digits. */
export function MfaCodeInput({
  id,
  value,
  onChange,
  disabled,
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const t = useTranslations('TwoFactor');
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id} className="text-foreground">
        {t('codeLabel')}
      </Label>
      <Input
        id={id}
        value={value}
        onChange={(e) =>
          onChange(e.target.value.replace(/\D/g, '').slice(0, MFA_CODE_LENGTH))
        }
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="000000"
        className="text-center font-mono text-lg tracking-[0.4em]"
        disabled={disabled}
        autoFocus={autoFocus}
        required
      />
    </div>
  );
}
