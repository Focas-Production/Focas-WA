import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { memoryDb } from '@/lib/test/memory-db';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (s: string) => s,
  encrypt: (s: string) => s,
}));

// Control the SSRF guard per-test.
vi.mock('@/lib/webhooks/ssrf', () => ({
  isDeliverableUrl: vi.fn(async () => true),
}));

import {
  deliverDueWebhooks,
  dispatchWebhookEvent,
  nextRetryAt,
} from './deliver';
import { isDeliverableUrl } from './ssrf';
import { WEBHOOK_EVENTS } from './events';
import { sampleEventData } from './samples';
import { verifySignatureHeader } from './sign';

let mem: ReturnType<typeof memoryDb>;
const db = () => mem.client as unknown as SupabaseClient;
const fetchMock = vi.fn();
const answer = (status: number) => new Response('x', { status });
const endpoint = (id: string, extra = {}) => ({
  id,
  account_id: 'a',
  url: `https://${id}.test/hook`,
  secret: `s-${id}`,
  events: ['message.received'],
  is_active: true,
  paused_reason: null,
  ...extra,
});
const dispatch = (data: unknown = { x: 1 }) =>
  dispatchWebhookEvent(db(), 'a', 'message.received', data);
const recorded = () =>
  mem.rpcs.filter(([n]) => n === 'record_webhook_attempt').map(([, a]) => a);
const deliveries = () => mem.tables.webhook_deliveries ?? [];

beforeEach(() => {
  mem = memoryDb();
  mem.tables.webhook_endpoints = [endpoint('one')];
  vi.mocked(isDeliverableUrl).mockResolvedValue(true);
  fetchMock.mockReset().mockImplementation(async () => answer(200));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('dispatchWebhookEvent', () => {
  it('stores, signs and sends the event', async () => {
    await dispatch();
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://one.test/hook');
    expect(opts.redirect).toBe('manual');
    expect(opts.headers['X-Wacrm-Event']).toBe('message.received');
    expect(
      verifySignatureHeader(opts.headers['X-Wacrm-Signature'], opts.body, 's-one', Date.now() / 1000)
    ).toBe(true);
    expect(deliveries()).toMatchObject([
      { endpoint_id: 'one', status: 'pending', attempts: 1, payload: opts.body },
    ]);
    expect(recorded()).toMatchObject([
      { p_id: deliveries()[0].id, p_ok: true, p_status: 200, p_retry_at: null },
    ]);
  });

  it('gives every endpoint the same event id', async () => {
    mem.tables.webhook_endpoints.push(endpoint('two'));
    await dispatch();
    const ids = fetchMock.mock.calls.map(([, o]) => JSON.parse(o.body).id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it.each([
    ['an error', () => Promise.resolve(answer(500)), { p_status: 500, p_error: 'http' }],
    ['a redirect', () => Promise.resolve(answer(302)), { p_status: 302, p_error: 'http' }],
    ['no connection', () => Promise.reject(new TypeError('fetch failed')), { p_status: null, p_error: 'connection' }],
    ['a timeout', () => Promise.reject(new DOMException('late', 'TimeoutError')), { p_status: null, p_error: 'timeout' }],
  ])('schedules a retry after %s', async (_n, reply, expected) => {
    fetchMock.mockImplementation(reply);
    await dispatch();
    expect(recorded()[0]).toMatchObject({ p_ok: false, ...expected });
    expect(Date.parse(recorded()[0].p_retry_at as string)).toBeGreaterThan(Date.now() + 50_000);
  });

  it('does not retry an address that is gone', async () => {
    fetchMock.mockResolvedValue(answer(410));
    await dispatch();
    expect(recorded()[0]).toMatchObject({ p_ok: false, p_status: 410, p_retry_at: null });
  });

  it('never contacts a private address', async () => {
    vi.mocked(isDeliverableUrl).mockResolvedValue(false);
    await dispatch();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()[0]).toMatchObject({ p_ok: false, p_error: 'blocked_url' });
  });

  it('keeps events of a paused endpoint, not of one switched off', async () => {
    mem.tables.webhook_endpoints = [
      endpoint('paused', { is_active: false, paused_reason: 'gone' }),
      endpoint('off', { is_active: false }),
    ];
    await dispatch();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deliveries()).toMatchObject([{ endpoint_id: 'paused', status: 'held', attempts: 0 }]);
  });

  it('still sends when the delivery cannot be stored', async () => {
    const from = mem.client.from;
    mem.client.from = ((t: string) =>
      t === 'webhook_deliveries'
        ? { insert: async () => ({ error: { message: 'no such table' } }) }
        : from(t)) as typeof from;
    await dispatch();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(recorded()).toEqual([]);
  });

  it('never throws, and ignores other accounts and events', async () => {
    mem.tables.webhook_endpoints = [
      endpoint('theirs', { account_id: 'b' }),
      endpoint('other', { events: ['ticket.created'] }),
    ];
    await dispatch();
    expect(fetchMock).not.toHaveBeenCalled();
    mem.client.from = () => {
      throw new Error('db down');
    };
    await expect(dispatch()).resolves.toBeUndefined();
  });
});

describe('deliverDueWebhooks', () => {
  const claim = (...batches: unknown[][]) => {
    const rpc = mem.client.rpc;
    mem.client.rpc = (async (name: string, args: never) => {
      if (name === 'claim_webhook_deliveries') return { data: batches.shift() ?? [], error: null };
      return rpc(name, args);
    }) as typeof rpc;
  };
  const due = (id: string, attempts: number) => ({
    id, endpoint_id: 'one', event: 'message.received', payload: `{"id":"${id}"}`,
    attempts, url: 'https://one.test/hook', secret: 's',
  });

  it('sends batches until none are left, repeating the stored bytes', async () => {
    claim(Array.from({ length: 30 }, (_, i) => due(`d${i}`, 2)), [due('last', 2)]);
    expect(await deliverDueWebhooks(db())).toBe(31);
    expect(fetchMock.mock.calls.at(-1)![1].body).toBe('{"id":"last"}');
  });
  it('gives up after the last retry', async () => {
    fetchMock.mockImplementation(async () => answer(503));
    claim([due('a', 10), due('b', 11)]);
    await deliverDueWebhooks(db());
    expect(recorded().find((r) => r.p_id === 'a')!.p_retry_at).not.toBeNull();
    expect(recorded().find((r) => r.p_id === 'b')!.p_retry_at).toBeNull();
  });
  it('reports a database problem', async () => {
    mem.client.rpc = (async () => ({ data: null, error: { message: 'down' } })) as never;
    await expect(deliverDueWebhooks(db())).rejects.toThrow('down');
  });
});

it('retries for about 24 hours', () => {
  let at = 0;
  let attempts = 1;
  for (let next = nextRetryAt(attempts, at); next; next = nextRetryAt(++attempts, at)) at = Date.parse(next);
  expect(attempts).toBe(11);
  expect(at / 3_600_000).toBeCloseTo(23.85, 1);
});

it('has a sample for every event', () => {
  for (const event of WEBHOOK_EVENTS) expect(Object.keys(sampleEventData(event)).length).toBeGreaterThan(0);
});
