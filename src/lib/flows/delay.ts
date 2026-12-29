/** Longest wait a Time Delay step accepts. */
export const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

const UNIT_MS = {
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
} as const;

/** Milliseconds a Time Delay step waits, or null when it isn't filled in. */
export function delayMs(config: Record<string, unknown>): number | null {
  const amount = Number(config.amount);
  const unit = UNIT_MS[config.unit as keyof typeof UNIT_MS];
  if (!unit || !Number.isFinite(amount) || amount <= 0) return null;
  return amount * unit;
}
