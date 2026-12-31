// Broadcasts → API sends: what each API request leaves in the log.
import { beforeEach, expect, it, vi } from 'vitest';
import { memoryDb } from '@/lib/test/memory-db';

const h = vi.hoisted(() => ({ key: vi.fn(), send: vi.fn() }));
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }));
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }));
vi.mock('@/lib/whatsapp/send-message', async (original) => ({
  ...(await original<object>()),
  sendMessageToConversation: h.send,
}));
import { SendMessageError } from '@/lib/whatsapp/send-message';
import { POST } from './route';

let mem: ReturnType<typeof memoryDb>;
const post = async (body: object, headers = {}) =>
  (
    await POST(
      new Request('http://x/y', {
        method: 'POST',
        body: JSON.stringify(body),
        headers,
      })
    )
  ).status;
const TO = '+919876543210';
const template = { type: 'template', template: { name: 'welcome' } };
const logged = () => mem.tables.api_sends ?? [];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mem = memoryDb();
  mem.tables.whatsapp_config = [{ id: 'w', account_id: 'a', user_id: 'o' }];
  h.key.mockResolvedValue({
    supabase: mem.client,
    accountId: 'a',
    keyId: 'k',
  });
  h.send.mockResolvedValue({ messageId: 'm1', whatsappMessageId: 'wamid' });
});

it('logs a sent template with its key and message', async () => {
  expect(await post({ to: TO, ...template })).toBe(201);
  expect(logged()).toHaveLength(1);
  expect(logged()[0]).toMatchObject({
    account_id: 'a',
    api_key_id: 'k',
    template_name: 'welcome',
    message_id: 'm1',
  });
  expect(logged()[0]).not.toHaveProperty('error');
});

it('logs why WhatsApp or the wallet refused it, with the contact', async () => {
  h.send.mockRejectedValue(
    new SendMessageError('insufficient_balance', 'Insufficient balance', 402)
  );
  expect(await post({ to: TO, ...template })).toBe(402);
  expect(logged()[0]).toMatchObject({
    contact_id: mem.tables.contacts[0].id,
    recipient: TO,
    error: 'Insufficient balance',
  });
  expect(logged()[0]).not.toHaveProperty('message_id');
});

it.each([
  ['no country code', { to: '9876543210', ...template }, '9876543210'],
  ['no number', template, null],
  [
    'a number that is not text',
    { to: 919876543210, ...template },
    '919876543210',
  ],
  ['no template name', { to: TO, type: 'template' }, TO],
])('logs a request with %s', async (_name, body, recipient) => {
  // Shows that 9876543210 is an Indian number without its 91.
  mem.tables.contacts = [
    { id: 'c', account_id: 'a', phone: TO, phone_normalized: TO.slice(1) },
  ];
  expect(await post(body)).toBe(400);
  expect(h.send).not.toHaveBeenCalled();
  expect(logged()).toHaveLength(1);
  expect(logged()[0]).toMatchObject({ recipient, contact_id: null });
  expect(logged()[0].error).toBeTruthy();
});

it('hides internal errors and cuts oversized values', async () => {
  h.send.mockRejectedValue(new Error('secret host'));
  expect(await post({ to: TO, ...template })).toBe(500);
  expect(logged()[0].error).toBe('Internal server error');
  await post({ to: '9'.repeat(5000), ...template });
  expect(String(logged()[1].recipient)).toHaveLength(64);
});

it('does not log other message types', async () => {
  expect(await post({ to: TO, text: 'Hi' })).toBe(201);
  expect(await post({ text: 'Hi' })).toBe(400);
  expect(logged()).toHaveLength(0);
});

it('logs a repeated request once', async () => {
  const again = { 'Idempotency-Key': 'deal-1' };
  await post({ to: TO, ...template }, again);
  await post({ to: TO, ...template }, again);
  expect(logged()).toHaveLength(1);
});

it.each([
  [
    'returns an error',
    () => ({ insert: async () => ({ error: { message: 'no such table' } }) }),
  ],
  [
    'throws',
    () => {
      throw new Error('db down');
    },
  ],
])('a sent message stays a success when the log %s', async (_name, broken) => {
  const from = mem.client.from;
  mem.client.from = ((t: string) =>
    t === 'api_sends' ? broken() : from(t)) as typeof from;
  expect(await post({ to: TO, ...template })).toBe(201);
});
