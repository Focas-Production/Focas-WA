import { after } from 'next/server';

import { supabaseAdmin } from '@/lib/flows/admin-client';
import { deliverDueWebhooks } from './deliver';

/** Put a delivery back in the queue, with a fresh set of retries. */
export const requeued = () => ({
  status: 'pending',
  attempts: 0,
  next_attempt_at: new Date().toISOString(),
  response_status: null,
  error: null,
});

/** Don't make the person who pressed "Resend" wait for the next cron run. */
export function deliverSoon() {
  after(() =>
    deliverDueWebhooks(supabaseAdmin(), 20_000).catch((err) =>
      console.error('[webhooks] resend failed:', err)
    )
  );
}
