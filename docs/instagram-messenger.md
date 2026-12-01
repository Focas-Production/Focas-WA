# Instagram Direct & Facebook Messenger

Instagram DMs and Messenger chats show up in the same inbox as WhatsApp.
Each conversation has a channel, shown by the small badge on the avatar,
and the inbox can be filtered by channel. Replies, media, flows,
automations and the AI auto-reply all work on these channels too.

## What works

| Feature | WhatsApp | Instagram / Messenger |
| --- | --- | --- |
| Text, images, video, audio, files | ✅ | ✅ (captions go out as a second message) |
| Interactive buttons / lists | ✅ | ✅ shown as **quick replies** (up to 13, titles cut to 20 chars) |
| Flows, automations, AI auto-reply | ✅ | ✅ |
| Templates / broadcasts | ✅ | ❌ (WhatsApp only, so template steps fail with a clear error) |
| Delivered / read ticks | ✅ | ✅ |
| Customer reactions, unsend, story replies, story mentions | ✅ | ✅ (received) |
| Sending reactions | ✅ | ❌ |
| Replies sent from the Instagram app / Page inbox | n/a | ✅ copied into the thread |

**Reply window:** Meta allows replies within **24 hours** of the
customer's last message. After that, the server tries again with the
`HUMAN_AGENT` tag, which allows replies for up to **7 days**, but only if
your app has been approved for Human Agent. Once 7 days have passed, the
composer is locked until the customer writes again.

A person who only messages on Instagram or Messenger becomes a contact
without a phone number. WhatsApp broadcasts skip these contacts.

## Setup

1. **Run the migration** `supabase/migrations/051_social_channels.sql`.
2. **Environment** (same Meta app as WhatsApp):
   - `META_APP_ID`, `META_APP_SECRET` (already used for WhatsApp)
   - `NEXT_PUBLIC_META_APP_ID` (needed for the *Continue with Facebook* button)
   - `META_SOCIAL_VERIFY_TOKEN`: any random string
   - optional `NEXT_PUBLIC_META_SOCIAL_CONFIG_ID`: a Facebook Login for Business configuration id
3. **Meta app** (developers.facebook.com):
   - Add the **Messenger** and **Instagram** products.
   - Messenger → Webhooks → **Page** object: callback
     `https://<your-domain>/api/social/webhook`, verify token =
     `META_SOCIAL_VERIFY_TOKEN`. Subscribe to `messages`,
     `messaging_postbacks`, `message_deliveries`, `message_reads`,
     `message_echoes`, `message_reactions`.
   - Instagram → Webhooks → **Instagram** object: same URL and token.
     Subscribe to `messages`, `messaging_postbacks`, `messaging_seen`,
     `message_reactions`.
   - Permissions: `pages_show_list`, `pages_messaging`,
     `pages_manage_metadata`, `pages_read_engagement`, `instagram_basic`,
     `instagram_manage_messages`, `business_management`. While the app is
     in development mode, only app admins and testers can connect. Get
     **Advanced Access** through App Review before going live.
   - On the Instagram account: it must be a **professional** account
     (Business or Creator), linked to the Facebook Page, with
     *Allow access to messages* turned on (Instagram app → Settings →
     Messages and story replies → Message controls → Connected tools).
4. **Connect** in *Settings → Instagram & Messenger*: click
   **Continue with Facebook**, pick the Page(s), and tick Messenger and/or
   Instagram. Or paste a Page access token under *Connect with a Page
   access token instead* (a non-expiring System User token works well).
   Connecting also subscribes the Page to the app's webhooks.

## How it works

- `social_channels` holds one row per connected Page (Messenger) or
  Instagram account. Its Page access token is encrypted with
  `ENCRYPTION_KEY`. Instagram messages are sent through the linked Page
  (`POST /{page-id}/messages`).
- `conversations.channel` is `whatsapp`, `instagram` or `messenger`. A
  contact gets one thread per channel.
- Contacts are matched on `messenger_psid` / `instagram_igsid`. These
  IDs are page-scoped, so the same person messaging two different Pages
  becomes two contacts.
- Inbound media and profile pictures are copied into the `chat-media`
  bucket, because Meta's CDN links expire.
- The webhook payloads for `message.received` / `message.sent` include a
  `channel` field. For Instagram and Messenger, `phone` is `null` and
  `channel_user_id` carries the PSID / IGSID.

## Comment automations (comment → DM)

*Comment Automations* in the sidebar replies to comments on Instagram
posts/reels and Facebook Page posts, and DMs the commenter, the way
ManyChat's comment growth tool does.

**A rule has:**

- **Where:** one connected Instagram account or Facebook Page, and
  either *any post* (including future ones) or chosen posts.
- **When:** any comment, or comments containing a keyword. Matching is
  whole-word and ignores case, so `link` matches "Link please!" but not
  "linked". You can add exclude words. Replies inside a thread are
  ignored unless you turn them on.
- **Public reply:** up to 10 variations; one is picked at random per
  comment.
- **DM:** an opening message, plus an optional button. With a button,
  the link message is sent when the person taps it. The tap is a real
  message from them, so it opens the normal 24-hour window. Without a
  button, the link is added to the opening message.
- **Follow gate (Instagram):** on tap, checks `is_user_follow_business`.
  If they don't follow, it asks them to follow and tap again. If Meta
  won't say either way, it sends the link anyway rather than locking
  the person out.
- **Once per person per post**, and **tags** applied to the contact.

Placeholders `{{first_name}}`, `{{name}}` and `{{username}}` work in
replies and DMs.

**Precedence:** each comment is handled by at most one rule. Rules for
specific posts beat any-post rules, keyword rules beat any-comment
rules, and the oldest rule wins a tie.

**Meta rules to know:** a private reply is allowed **once per comment,
within 7 days**, and you can't message the person again until they
reply. That's why the button flow works best.

### Setup

1. Apply `supabase/migrations/054_comment_automations.sql`.
2. In the Meta app:
   - **Instagram → Webhooks → Instagram object:** also subscribe the
     `comments` field.
   - **Messenger → Webhooks → Page object:** also subscribe `feed`
     (needed for Facebook Page post comments).
   - Permissions (Advanced Access through App Review for live use):
     `instagram_manage_comments`, `pages_manage_engagement` and
     `pages_read_user_content`, on top of the ones listed above.
3. **Reconnect** the Page in *Settings → Instagram & Messenger* so
   Facebook grants the new permissions. Connecting now also subscribes
   the Page to `feed`. If Meta refuses that (missing permission or the
   field isn't enabled on the app), the messaging fields are still
   subscribed, so DMs keep working; only Facebook comment automations
   stay silent until it's fixed.
4. Make sure `/api/automations/cron` is scheduled. It also retries
   comment replies and DMs that hit a temporary Meta error (rate limits,
   5xx), backing off 1 min → 5 → 15 → 60, up to 5 attempts.

### How it works

- Comments arrive on the same `/api/social/webhook` endpoint as
  `entry[].changes` (`comments` for Instagram, `feed` with
  `item=comment, verb=add` for Pages).
- `comment_automation_events` keeps one row per handled comment.
  `UNIQUE (channel, comment_id)` makes Meta redeliveries a no-op, and a
  partial unique index on `dedupe_key` enforces once-per-person-per-post
  even when two comments arrive at the same time. A failed attempt
  releases that lock.
- The private reply (`POST /{page-id}/messages` with
  `recipient.comment_id`) returns the person's PSID / IGSID. That
  creates or links the contact and conversation, and the DM is copied
  into the thread. If Meta rejects the button (`code 100`), the DM is
  re-sent without it and with the link inline.
- The button is a quick reply whose payload is `CA1:<event id>`. The
  webhook sends these taps to the comment engine before flows,
  automations and AI auto-reply, so a "first message" automation
  doesn't fire on top of the link.
- Disconnecting a channel keeps its rules (`social_channel_id` becomes
  NULL). Reconnecting the same Page / Instagram account re-links them.
