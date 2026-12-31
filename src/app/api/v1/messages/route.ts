// ============================================================
// POST /api/v1/messages — send a WhatsApp message via the public API.
//
// The headline public endpoint (issue #245). Unlike the dashboard's
// `/api/whatsapp/send` (which takes an internal `conversation_id`),
// this takes a phone number — what an external automation actually
// has — resolves-or-creates the contact + conversation, then runs the
// same shared send core.
//
// Auth: API key with the `messages:send` scope. Account context (and
// the service-role client) come from `requireApiKey`.
//
// Body:
//   {
//     "to": "+14155550123",                 // required, E.164 with country code
//     "type": "text",                        // text|template|image|video|document|audio (default: text)
//     "text": "Hello!",                      // text body, or media caption
//     "media_url": "https://…/file.pdf",     // required for image/video/document/audio
//     "filename": "invoice.pdf",             // optional, document filename
//     "template": {                          // required when type=template
//       "name": "order_update",
//       "language": "en_US",
//       "params": ["A123"]                   // positional body values, or
//               | { "order_id": "A123" }     // named: keyed by template variable, or
//               | { "body": [...] | {...}, "headerMediaUrl": "…", "headerFilename": "report.pdf", "buttonParams": { "0": "…" } }
//       "require_category": "utility"        // optional: refuse (400, nothing sent or
//                                            // charged) unless the template is in this
//                                            // category — utility|marketing|authentication
//     },
//     "reply_to_message_id": "<uuid>",       // optional, must be in the same conversation
//     "name": "Jane Doe"                     // optional, names a newly-created contact
//   }
//
// An `Idempotency-Key` header makes a retry safe.
//
// Response (201):
//   { "data": { "message_id", "whatsapp_message_id", "conversation_id",
//               "contact_id", "contact_created" } }
// ============================================================

import type { NextResponse } from 'next/server';

import { requireApiKey, type ApiKeyContext } from '@/lib/auth/api-context';
import { withIdempotency } from '@/lib/api/v1/idempotency';
import { recordApiSend, type ApiSend } from '@/lib/api/v1/api-sends';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import {
  sendMessageToConversation,
  validateSendMessageParams,
  SendMessageError,
} from '@/lib/whatsapp/send-message';
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive';
import {
  assertTemplateCategory,
  parseRequiredCategory,
} from '@/lib/whatsapp/template-category';

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'messages:send');
    return await withIdempotency(request, ctx, () => send(request, ctx));
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

async function send(request: Request, ctx: ApiKeyContext): Promise<NextResponse> {
  // Template messages are listed under Broadcasts → API sends, refused or not.
  let log: ApiSend | null = null;
  try {
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const to = typeof body.to === 'string' ? body.to.trim() : '';
    const type = typeof body.type === 'string' ? body.type : 'text';

    // `template.params` goes to the send core untouched — it accepts a
    // positional array, a named map ({ "name": "Ravi" }) or a structured
    // object, and validates each against the template definition.
    const template =
      body.template && typeof body.template === 'object'
        ? (body.template as Record<string, unknown>)
        : null;
    const templateMessageParams = template?.params;

    if (type === 'template') {
      log = {
        templateName: typeof template?.name === 'string' ? template.name : null,
        recipient: to || (typeof body.to === 'number' ? String(body.to) : null),
      };
    }
    if (!to) {
      throw new SendMessageError('bad_request', "'to' is required", 400);
    }

    // Validate the message shape BEFORE resolveConversationByPhone
    // finds-or-creates a contact + conversation, so a bad payload 400s
    // without leaving an orphan contact/conversation behind.
    // Validated by `validateSendMessageParams` below; the cast just bridges
    // the untyped JSON body to the send-core param type.
    const interactivePayload =
      body.interactive_payload && typeof body.interactive_payload === 'object'
        ? (body.interactive_payload as InteractiveMessagePayload)
        : null;

    validateSendMessageParams({
      messageType: type,
      contentText: typeof body.text === 'string' ? body.text : null,
      mediaUrl: typeof body.media_url === 'string' ? body.media_url : null,
      templateName: typeof template?.name === 'string' ? template.name : null,
      interactivePayload,
    });

    // Optional category guard — before the contact/conversation is
    // created and before any wallet charge.
    const requiredCategory =
      type === 'template' ? parseRequiredCategory(template?.require_category) : null;
    if (requiredCategory && typeof template?.name === 'string') {
      await assertTemplateCategory(
        ctx.supabase,
        ctx.accountId,
        template.name,
        typeof template.language === 'string' ? template.language : null,
        requiredCategory
      );
    }

    // Find-or-create the conversation for this phone, then send. Both
    // steps share `SendMessageError`, so one catch maps the whole
    // pipeline to the envelope.
    const resolved = await resolveConversationByPhone(
      ctx.supabase,
      ctx.accountId,
      to,
      typeof body.name === 'string' ? body.name : null
    );
    if (log) log.contactId = resolved.contactId;

    const result = await sendMessageToConversation(
      ctx.supabase,
      ctx.accountId,
      {
        conversationId: resolved.conversationId,
        messageType: type,
        contentText: typeof body.text === 'string' ? body.text : null,
        mediaUrl: typeof body.media_url === 'string' ? body.media_url : null,
        filename: typeof body.filename === 'string' ? body.filename : null,
        templateName: typeof template?.name === 'string' ? template.name : null,
        templateLanguage:
          typeof template?.language === 'string' ? template.language : null,
        templateMessageParams,
        interactivePayload,
        replyToMessageId:
          typeof body.reply_to_message_id === 'string'
            ? body.reply_to_message_id
            : null,
        chargeSource: { source: 'api', sourceRef: ctx.keyId },
      }
    );

    if (log) await recordApiSend(ctx, { ...log, messageId: result.messageId });

    return ok(
      {
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        conversation_id: resolved.conversationId,
        contact_id: resolved.contactId,
        contact_created: resolved.contactCreated,
      },
      201
    );
  } catch (err) {
    if (log) {
      await recordApiSend(ctx, {
        ...log,
        error:
          err instanceof SendMessageError
            ? err.message
            : 'Internal server error',
      });
    }
    if (err instanceof SendMessageError) {
      return fail(err.code, err.message, err.status);
    }
    return toApiErrorResponse(err);
  }
}
