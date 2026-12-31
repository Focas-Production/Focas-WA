# Public API (`/api/v1`)

The public API lets you drive your wacrm instance from your own
scripts and automations — send messages, manage contacts, launch
broadcasts — without going through the dashboard UI.

> **Status:** stable. Authentication, scopes, rate limiting, the
> messages / contacts / conversations / broadcasts endpoints, and
> outbound event [webhooks](#webhooks) all ship now.

## Authentication

Every request authenticates with an **API key**, sent as a bearer
token:

```
Authorization: Bearer wacrm_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Keys are **account-scoped**: a key acts on exactly one account, the
one it was created in. There is no cross-account access.

### Creating a key

In the dashboard: **Settings → API keys → New API key**. Only
**admins and owners** can create keys.

1. Give the key a name (after the integration that will use it).
2. Grant the **scopes** it needs — nothing more (see below).
3. Copy the key. **The full key is shown exactly once.** wacrm
   stores only a SHA-256 hash, so it can never be shown again. If you
   lose it, revoke it and create a new one.

### Revoking a key

**Settings → API keys → Revoke.** Revocation is effective on the
key's next request. Revoked keys stay in the list as an audit trail.

## Scopes

A key can do only what its scopes allow — independent of who created
it. Grant the minimum.

| Scope                | Allows                                   |
| -------------------- | ---------------------------------------- |
| `messages:send`      | Send WhatsApp messages, list templates, start chatbots |
| `messages:read`      | Read messages and delivery status        |
| `contacts:read`      | List and read contacts                   |
| `contacts:write`     | Create and update contacts               |
| `conversations:read` | List and read conversations              |
| `broadcasts:send`    | Launch broadcast campaigns               |
| `webhooks:manage`    | Register and manage outbound webhooks    |

A key with **no scopes** still authenticates and can call
`GET /api/v1/me` — useful for verifying a key works.

## Response envelope

Every response uses one of two shapes:

```jsonc
// success
{ "data": { /* ... */ } }

// failure
{ "error": { "code": "forbidden", "message": "This API key is missing the 'messages:send' scope" } }
```

Branch on `error.code` (stable); `error.message` is for humans and
may be reworded.

| Status | `code`         | Meaning                                          |
| ------ | -------------- | ------------------------------------------------ |
| 401    | `unauthorized` | Missing / malformed / unknown / revoked / expired key |
| 403    | `forbidden`    | Valid key, but missing the required scope        |
| 429    | `rate_limited` | Per-key rate limit exceeded                      |
| 400    | `bad_request`  | Malformed input                                  |
| 404    | `not_found`    | No such resource                                 |
| 500    | `internal`     | Server error                                     |

## Phone numbers

Always send the **full number with country code**: `+919876543210`,
`919876543210` and `+91 98765-43210` all work and mean the same.

Every digit has to match, so a request never reaches someone whose number
merely ends the same way. If you leave the country code out and a contact has
that number with one, nothing is sent and you get `country_code_missing` (400);
`/chatbots/{id}/trigger` answers `contact_not_found` (404), `/typing` answers
`unknown_contact`, and a broadcast counts the recipient as `rejected`. If your
other system stores local numbers, add the country code before calling.

A contact that was *saved* in wacrm without a country code is still found by
the full number.

## Safe retries (`Idempotency-Key`)

Automation tools repeat a request when the connection drops or times out,
even if the first one worked. To never send twice, add a header that names the
action, such as the record id plus the step:

```bash
-H "Idempotency-Key: deal-48213-payment-reminder"
```

Supported by `POST /api/v1/messages`, `POST /api/v1/chatbots/{id}/trigger` and
`POST /api/v1/broadcasts`. Without the header nothing changes. The key is 1 to
255 characters without spaces, belongs to your API key, and is remembered for
24 hours.

| Repeating a request with the same key | You get |
| --- | --- |
| The first one succeeded | The same response again, with `Idempotency-Replayed: true` |
| The first one failed with a 4xx | It runs again, because nothing was done |
| The first one failed with a 5xx | The same error again, because a message may have gone out. Check the chat, then use a new key |
| The first one hasn't finished | `idempotency_in_progress` (409). Retry after a few seconds; if it stays, the server stopped halfway, so check the chat |
| The body or endpoint is different | `idempotency_key_reused` (422) |

`idempotency_unavailable` (503) means the key could not be checked and nothing
was done. If it persists, migration `070_api_idempotency.sql` is missing.

## Connecting Zoho Flow, Bigin and other tools

Any tool that can send an HTTP request (webhook) with custom headers works:

1. Create **one API key per tool**, with only the scopes it needs, so you can
   revoke one without breaking the others.
2. Send `Authorization: Bearer <key>`, `Content-Type: application/json` and an
   `Idempotency-Key` built from the record and step.
3. Send phone numbers with their country code.
4. Repeat only on `429` (wait for `Retry-After`), `503` and connection errors,
   always with the same `Idempotency-Key`. Other errors need a change first.

To start a chatbot for someone who hasn't written in the last 24 hours, send a
template first and start the chatbot when the `message.received`
[webhook](#webhooks) reports their reply.

## Rate limits

Requests are limited **per key**: **120 requests per minute**. On a
`429`, these headers tell you when to retry:

- `Retry-After` — seconds until the window resets
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`

> The limiter is in-memory and **per process**. A single-instance
> deploy (the common case for a self-hosted fork) is fine as-is. If
> you scale to multiple instances, swap the limiter for a shared
> store (Redis/Upstash) — see the note at the top of
> `src/lib/rate-limit.ts`. The limit is otherwise unenforced across
> instances.

## Endpoints

### `GET /api/v1/me`

Returns the account a key is bound to and the scopes it carries.
Requires only a valid key (no scope). Use it to verify a key works
and to discover its scopes.

```bash
curl https://your-crm.example.com/api/v1/me \
  -H "Authorization: Bearer wacrm_live_xxx"
```

```json
{
  "data": {
    "account": { "id": "…", "name": "Acme Inc" },
    "key": { "id": "…", "scopes": ["messages:send"] }
  }
}
```

### `POST /api/v1/messages`

Send a WhatsApp message to a phone number. Scope: `messages:send`. You
pass an **E.164 number**, not an internal id — the endpoint
finds-or-creates the contact + conversation, then sends.

**Customers who hide their number.** With a WhatsApp username, a customer
can write to you without showing their phone number. Meta then gives only a
user id such as `IN.1199669462526114`. The `message.received` webhook has it
in `user_id`, and `phone` is `""`. Pass that id as `to` here, in
`/api/v1/typing` and in `/api/v1/chatbots/{id}/trigger`. Login code
(authentication) templates need a phone number and return `phone_required`
(400). Broadcasts take phone numbers only.

```bash
curl -X POST https://your-crm.example.com/api/v1/messages \
  -H "Authorization: Bearer wacrm_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{ "to": "+14155550123", "type": "text", "text": "Hi 👋" }'
```

`type` is `text` (default), `template`, or a media kind (`image` /
`video` / `document` / `audio`). Media needs `media_url` (and optional
`filename`); `text` doubles as the caption. `template` needs a
`template` object:

```jsonc
{
  "to": "+14155550123",
  "type": "template",
  "template": {
    "name": "order_update",
    "language": "en_US",
    "params": ["A123"]        // positional body vars, a named map ({ "order_id": "A123" }),
                              // or a structured object ({ "body", "headerText", "headerMediaUrl", "buttonParams" })
  },
  "reply_to_message_id": "<uuid>"   // optional; must be in the same conversation
}
```

Response (201):

```json
{
  "data": {
    "message_id": "…",
    "whatsapp_message_id": "wamid.…",
    "conversation_id": "…",
    "contact_id": "…",
    "contact_created": true
  }
}
```

Domain error codes beyond the table above: `whatsapp_not_configured`
(400), `country_code_missing` (400, see [Phone numbers](#phone-numbers)), `meta_error` (502 — the request reached Meta and it rejected the
send), `template_malformed` (500).

Template messages sent here are listed in the CRM under **Broadcasts → API
sends** with their status, failure reason and API key, including requests
refused with one of the errors above. Other message types are not.

### `POST /api/v1/typing`

Show "typing…" (and blue ticks) on a contact's phone while your bot
prepares its reply — wacrm sends Meta's read + typing acknowledgment
with its own stored token, so your integration never needs a Meta
access token for this. Scope: `messages:send`.

Body — one of:

```jsonc
{ "whatsapp_message_id": "wamid.…" }  // the inbound wamid you're replying to
                                       // (preferred — you have it from the
                                       // message.received webhook)
{ "to": "+14155550123" }               // contact phone; wacrm resolves their
                                       // latest inbound message
```

The indicator auto-dismisses after ~25s or as soon as your next message
lands, and is only valid inside the 24h session window. Cosmetic
semantics: soft failures return 200 with `{ "shown": false, "reason":
"unknown_message" | "unknown_contact" | "no_inbound" | "session_expired"
| "meta_rejected" }` — fire-and-forget, never retry. Success is
`{ "shown": true }`.

### `GET /api/v1/templates`

List the approved templates, i.e. those you can send. Scope:
`messages:send`. Not paginated.

```json
{
  "data": [
    {
      "name": "order_update",
      "language": "en_US",
      "category": "Utility",
      "body": "Hi {{1}}, your order has shipped.",
      "variables": [
        { "in": "body", "name": "1" },
        { "in": "button", "index": 0, "text": "Track" }
      ]
    }
  ]
}
```

`variables` lists every value a send needs and where it goes in
`template.params` of `POST /api/v1/messages`:

| `in` | Pass it as |
| --- | --- |
| `body` | `params.body[name]` |
| `header` | `params.headerText` |
| `header_media` | `params.headerMediaUrl`, a public link to the `format` (`image`, `video` or `document`) |
| `button` | `params.buttonParams[index]` |

### `GET /api/v1/chatbots`

List the active chatbots, i.e. those you can start. Scope:
`messages:send`. Returns `[{ "id", "name", "description" }]`.

### `POST /api/v1/chatbots/{id}/trigger`

Start a chatbot in a contact's WhatsApp chat. Scope: `messages:send`.
The contact must have written to you in the last 24 hours.

```bash
curl -X POST https://your-crm.example.com/api/v1/chatbots/<chatbot-id>/trigger \
  -H "Authorization: Bearer wacrm_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{ "to": "+14155550123" }'
```

A contact is only ever in one chatbot. If one is already running you get
`chatbot_running`; pass `"replace_running": true` to stop it and start
this one instead.

Response (201), once the chatbot has sent its first messages:

```json
{ "data": { "run_id": "…", "chatbot_id": "…", "contact_id": "…", "conversation_id": "…" } }
```

| Code | Status | Meaning |
| --- | --- | --- |
| `chatbot_not_found` / `contact_not_found` / `conversation_not_found` | 404 | Nothing with this id or number in your account |
| `chatbot_not_active` | 409 | Activate the chatbot first |
| `session_expired` | 409 | No message from the contact in 24 hours; send a template instead |
| `chatbot_running` | 409 | See `replace_running` above |
| `chatbot_failed` | 502 | It started but stopped with an error, e.g. WhatsApp refused a message. Earlier messages may have been sent, so don't retry blindly |

Note: a message sent through `POST /api/v1/messages` counts as a person
stepping in and pauses the contact's running chatbot.

### `GET /api/v1/contacts`

List contacts, newest first. Scope: `contacts:read`. Paginated (see
[Pagination](#pagination)). Optional filters: `?search=` (matches name
or phone), `?tag=<tagId>`, and `?allow_campaign=true|false`.

```json
{
  "data": [
    {
      "id": "…", "phone": "+14155550123", "user_id": null, "username": null, "name": "Jane Doe",
      "email": null, "company": "Acme", "avatar_url": null,
      "allow_campaign": true, "allow_api_templates": true,
      "allow_automation_templates": true,
      "tags": [{ "id": "…", "name": "vip", "color": "#3b82f6" }],
      "created_at": "…", "updated_at": "…"
    }
  ],
  "meta": { "next_cursor": "…" }
}
```

### `POST /api/v1/contacts`

Create a contact. Scope: `contacts:write`. `phone` (E.164) is required;
`name`, `email`, `company`, and `tags` (an array of tag names, created
if missing) are optional. **Find-or-create by phone:** an existing
match returns `200` with the existing contact; a new contact returns
`201`. The response body is the serialized contact (same shape as the
list rows above).

`allow_campaign` (boolean, optional) sets the contact's campaign
opt-in. Unlike the other fields it is applied to an **existing** contact
too, so you can sync opt-outs by phone with this endpoint.

### `GET` / `PATCH /api/v1/contacts/{id}`

Read or update one contact. Scopes: `contacts:read` / `contacts:write`.
`PATCH` updates only the fields you send (`name`, `email`, `company`,
`allow_campaign`, `allow_api_templates`, `allow_automation_templates`); pass `tags` (an array of tag names) to replace the
contact's tags. A contact in another account returns `404`.

### Campaign opt-out (`allow_campaign`)

Every contact has `allow_campaign`, `true` by default. Set it to
`false` to exclude that contact from **every broadcast campaign** —
dashboard campaigns (including scheduled ones that were queued before
the opt-out) and `POST /api/v1/broadcasts`. One-to-one sends
(`POST /api/v1/messages`, inbox, automations, flows) are not affected.

```bash
curl -X PATCH https://your-crm.example.com/api/v1/contacts/{id} \
  -H "Authorization: Bearer wacrm_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{ "allow_campaign": false }'
```

### Template permissions (`allow_api_templates`, `allow_automation_templates`)

Two more per-contact switches, both `true` by default:

| Field                        | When `false`                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `allow_api_templates`        | `POST /api/v1/messages` with `type: "template"` (and Shopify order notifications) to this contact fail with `403 contact_opted_out`. Nothing is charged. |
| `allow_automation_templates` | Automation steps that send a template to this contact fail (shown in the automation's logs). Nothing is charged. |

Free-form messages inside the 24-hour window, manual sends from the
inbox, and system messages are not affected.

### `GET /api/v1/conversations`

List conversations, newest first. Scope: `conversations:read`.
Paginated. Optional filters: `?status=` (`open` / `pending` / `closed`)
and `?contact_id=`. Each conversation embeds its contact + tags.

### `GET /api/v1/conversations/{id}`

Read one conversation. Scope: `conversations:read`. `404` if it belongs
to another account.

### `GET /api/v1/conversations/{id}/messages`

List a conversation's messages, newest first. Scope: `messages:read`.
Paginated. Each message includes its `direction` (`inbound` /
`outbound`), `status` (delivery state), `whatsapp_message_id`, and
`content_*`. The conversation is verified to belong to your account
first (`404` otherwise).

`sender_type` is `customer`, `agent` or `bot`. An `agent` message with
`sent_via_api: true` came from another app through `POST /api/v1/messages`, not
from a person. Messages sent before this field existed say `false`.

### `GET /api/v1/conversations/{id}/chatbot-runs`

The latest 100 chatbot runs in a conversation, newest first. Scope:
`messages:read`. Returns `[{ "id", "chatbot_id", "chatbot_name", "status",
"started_at", "ended_at" }]`. `status` is `active`, `completed`, `handed_off`,
`timed_out`, `paused_by_agent` or `failed`; `ended_at` is `null` while active.

### `POST /api/v1/broadcasts`

Launch a template broadcast to a list of recipients. Scope:
`broadcasts:send`. The broadcast + its recipient rows are persisted
immediately and the sends fan out in the background, so the call
returns fast — poll `GET /api/v1/broadcasts/{id}` for progress.

```bash
curl -X POST https://your-crm.example.com/api/v1/broadcasts \
  -H "Authorization: Bearer wacrm_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{
        "name": "July promo",
        "template_name": "promo_july",
        "template_language": "en_US",
        "recipients": [
          { "to": "+14155550123", "params": ["Jane"] },
          { "to": "+14155550124" }
        ]
      }'
```

Recipients are capped at **1000 per request** — split larger sends.
Invalid phone numbers are dropped and counted as `rejected`; contacts
with `allow_campaign: false` are skipped and counted as `opted_out` (if
every recipient opted out the call returns `400 all_opted_out`).
Response (202):

```json
{
  "data": {
    "broadcast_id": "…",
    "status": "sending",
    "total_recipients": 2,
    "accepted": 2,
    "rejected": 0,
    "opted_out": 0
  }
}
```

### `GET /api/v1/broadcasts/{id}`

Broadcast status + counts. Scope: `broadcasts:send`. `status` moves
`sending` → `sent`; `delivered_count` / `read_count` keep climbing as
Meta delivery webhooks arrive. `404` for another account's broadcast.

## Pagination

Every list endpoint pages the same way. Request a page size with
`?limit=` (default 50, max 100) and read the next page with the opaque
`meta.next_cursor` from the previous response:

```
GET /api/v1/contacts?limit=50
→ { "data": [ … ], "meta": { "next_cursor": "eyJ…" } }

GET /api/v1/contacts?limit=50&cursor=eyJ…
→ { "data": [ … ], "meta": { "next_cursor": null } }   // last page
```

Cursors are keyset-based (stable under concurrent inserts). Pass the
cursor back verbatim — don't parse it. `next_cursor: null` means the
last page.

## Webhooks

Rather than polling, register an endpoint and wacrm will POST to it when
things happen in your account. **Migration required:** apply
`supabase/migrations/028_webhook_endpoints.sql`.

### Events

| Event                    | Fires when                                        |
| ------------------------ | ------------------------------------------------- |
| `message.received`        | An inbound message arrives from a contact                       |
| `order.received`          | A contact sent a cart order from a catalog (fires in addition to `message.received`) |
| `message.sent`            | An outbound session message was sent (agent or bot)             |
| `template.message.sent`   | An outbound template message was sent (inbox/automation/broadcast) |
| `template.message.failed` | A template message failed to send or to be delivered            |
| `message.status_updated`  | A message you sent changed delivery status                      |
| `conversation.created`    | A new conversation is opened for a contact                      |
| `contact.created`         | A new contact was created (inbound message or API)              |

### Managing endpoints

All under scope `webhooks:manage`.

- `POST /api/v1/webhooks` — register `{ "url": "https://…", "events": ["message.received"] }`. `url` must be `https://`. **The response includes `secret` exactly once** — store it to verify signatures; wacrm keeps only an encrypted copy.
- `GET /api/v1/webhooks` — list your endpoints (never returns the secret).
- `GET /api/v1/webhooks/{id}` — read one.
- `PATCH /api/v1/webhooks/{id}` — update `url`, `events`, or `is_active` (re-enabling clears the failure counter and `paused_reason`).
- `DELETE /api/v1/webhooks/{id}` — remove one.

```bash
curl -X POST https://your-crm.example.com/api/v1/webhooks \
  -H "Authorization: Bearer wacrm_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{ "url": "https://example.com/hooks/wacrm", "events": ["message.received"] }'
# → 201 { "data": { "id": "…", "url": "…", "events": [...], "secret": "whsec_…" } }
```

### Delivery payload

Every delivery is a POST with this envelope; `id` is a unique per-
delivery uuid you can dedupe on, and `data` varies by `event`:

```json
{
  "id": "8f3c…",
  "event": "message.received",
  "occurred_at": "2026-07-01T12:00:00.000Z",
  "account_id": "…",
  "data": { /* per-event, see below */ }
}
```

Every event whose `data` has a `phone` also has `phone_e164`, the same number
with a leading `+` (`"+917305504500"`). Use it for CRMs that store numbers that
way, such as Zoho Bigin. It is `null` when the customer hides the number or its
country code may be missing. Both forms work as `to` in this API.

`data` by event:

```jsonc
// message.received
{ "conversation_id": "…", "contact_id": "…", "whatsapp_message_id": "wamid.…", "content_type": "text", "text": "Hi 👋",
  "phone": "917305504500", "phone_e164": "+917305504500", "user_id": "IN.1199669462526114", "username": "dinesh" }
// phone is "" when the customer hides it and it was never known: reply to
// user_id. user_id and username are null when WhatsApp did not send them.
// order.received — a cart sent from a product catalog. Fires in addition
// to message.received (whose text is a human-readable summary of the same
// cart). item_price and total_amount are in currency UNITS (1.5 = ₹1.50),
// not subunits — multiply by 100 yourself for gateways that want paise
// (e.g. Razorpay payment links). `name` comes from the local product map
// (Settings → Catalog products, migration 043): Meta's payload never
// carries product names and the catalog API is unavailable for
// coexistence numbers, so products are auto-captured on first order and
// named once by an admin; until then `name` is null.
{
  "conversation_id": "…", "contact_id": "…", "whatsapp_message_id": "wamid.…",
  "phone": "+917305504500", "phone_e164": "+917305504500", "wa_id": "917305504500",
  "sender_name": "Dinesh", "contact_name": "Dinesh S",
  "timestamp": "2026-08-27T04:17:00.000Z",
  "catalog_id": "…", "note": null,
  "items": [{ "product_retailer_id": "SKU123", "name": "CA Foundation MCQ Pack", "quantity": 1, "item_price": 1, "currency": "INR" }],
  "total_amount": 1, "currency": "INR"
}
// conversation.created
{ "conversation_id": "…", "contact_id": "…" }
// message.status_updated
{ "whatsapp_message_id": "wamid.…", "conversation_id": "…", "status": "delivered" }
```

Headers: `X-Wacrm-Event`, `X-Wacrm-Webhook-Id`, and `X-Wacrm-Signature`.

### Verifying the signature

`X-Wacrm-Signature: t=<unix_seconds>,v1=<hex>` where `v1 =
HMAC-SHA256(secret, "${t}.${rawBody}")`. Recompute it over the **raw
request body** and compare in constant time; reject if `t` is more than
a few minutes old (replay protection).

```js
const [, t, v1] = header.match(/t=(\d+),v1=([0-9a-f]+)/);
const expected = crypto.createHmac('sha256', secret)
  .update(`${t}.${rawBody}`).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
```

### Delivery semantics

An event reaches your endpoint **at least once**. Answer with any `2xx`
within 5 seconds; do slow work afterwards. Redirects are not followed.

- **Retries.** Anything else (an error, a redirect, no answer) is tried again
  after about 1, 5, 15 and 30 minutes, then 1, 2, 4, 4, 6 and 6 hours: 11
  attempts in about 24 hours. Retries run in `/api/automations/cron`, so that
  must be scheduled every minute.
- **Duplicates.** If your endpoint got an event but answered too late, it gets
  it again. The body, including `id`, is the same every time: **skip an `id`
  you have already handled**.
- **Order is not guaranteed.** Status updates in particular can arrive twice or
  out of order.
- **Pausing.** An endpoint is paused at once when it answers `410 Gone` (the
  address no longer exists), or when nothing got through for 24 hours. Admins
  get a notification, `is_active` becomes `false` and `paused_reason` is `gone`
  or `failing`. Events that happen meanwhile are saved for 30 days.
- **Resuming.** Fix the `url` if needed and set `is_active: true` (`PATCH`, or
  the switch in the dashboard). Then use **Resend** in *Settings → Webhooks* to
  send what was missed. An endpoint a person switched off saves nothing.

*Settings → Webhooks → Logs* shows each event with its status, retries and
payload. Events stay listed for a year; the payload is kept, and can be resent,
for 30 days. **Send test event** sends
made-up data with the real fields and `"test": true` next to `event`, which is
handy for mapping fields in Zoho Flow.

**Migration required:** `supabase/migrations/071_webhook_deliveries.sql` and
`073_webhook_log_one_year.sql`.

**Target restrictions (SSRF).** The `url` must be `https://` and must
resolve to a public address — requests to `localhost`, private/RFC1918
ranges, link-local (incl. cloud metadata `169.254.169.254`), and similar
internal targets are refused at delivery time.

## Roadmap

The public API now covers messaging, contacts, conversations,
broadcasts, and outbound webhooks — the full scope of
[#245](https://github.com/ArnasDon/wacrm/issues/245). Future ideas
(deals/pipelines, templates, flows) are not yet scheduled.
