/**
 * Meta error codes explained in plain words (`FailureReasons` in messages/*).
 * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
export const EXPLAINED_CODES = [
  '130472',
  '131026',
  '131042',
  '131047',
  '131049',
  '131050',
  '131053',
  '132000',
  '132001',
  '132015',
] as const;

export type ExplainedCode = (typeof EXPLAINED_CODES)[number];

// Not part of a longer number, such as a phone number in the text.
const CODE = new RegExp(`(?<!\\d)(${EXPLAINED_CODES.join('|')})(?!\\d)`);

/** The code in a stored failure text, if there is an explanation for it. */
export function explainedCode(
  error: string | null | undefined
): ExplainedCode | null {
  return (error?.match(CODE)?.[1] as ExplainedCode | undefined) ?? null;
}
