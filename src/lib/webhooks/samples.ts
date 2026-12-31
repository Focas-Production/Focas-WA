import type { WebhookEvent } from './events';

/**
 * Made-up data for "Send test event", with the same fields as the real event
 * so a receiver such as Zoho Flow can map them. The phone number and ids
 * belong to nobody.
 */
const phone = '919999999999';
const ids = {
  conversation_id: '00000000-0000-4000-8000-000000000001',
  contact_id: '00000000-0000-4000-8000-000000000002',
};
const whatsapp_message_id = 'wamid.TEST';
const sender = {
  phone,
  wa_id: phone,
  user_id: 'IN.1000000000000000',
  username: null,
  sender_name: 'Test Customer',
  contact_name: 'Test Customer',
};

export function sampleEventData(event: WebhookEvent): Record<string, unknown> {
  const now = new Date().toISOString();
  const message_id = '00000000-0000-4000-8000-000000000003';
  switch (event) {
    case 'message.received':
      return {
        ...ids,
        whatsapp_message_id,
        content_type: 'text',
        text: 'This is a test message',
        ...sender,
        timestamp: now,
        media_url: null,
        interactive_reply: null,
        reply_to_whatsapp_message_id: null,
        form_answers: null,
      };
    case 'order.received':
      return {
        ...ids,
        whatsapp_message_id,
        ...sender,
        timestamp: now,
        catalog_id: '1000000000000000',
        note: null,
        items: [
          {
            product_retailer_id: 'TEST-SKU',
            name: 'Test product',
            quantity: 1,
            item_price: 100,
            currency: 'INR',
          },
        ],
        total_amount: 100,
        currency: 'INR',
      };
    case 'message.sent':
      return {
        ...ids,
        message_id,
        whatsapp_message_id,
        content_type: 'text',
        text: 'This is a test message',
        phone,
        sender_type: 'agent',
      };
    case 'template.message.sent':
      return {
        ...ids,
        message_id,
        whatsapp_message_id,
        template_name: 'test_template',
        language: 'en_US',
        phone,
        sender_type: 'agent',
      };
    case 'template.message.failed':
      return {
        conversation_id: ids.conversation_id,
        whatsapp_message_id,
        template_name: 'test_template',
        phone,
        error: 'This is a test error',
      };
    case 'message.status_updated':
      return {
        whatsapp_message_id,
        conversation_id: ids.conversation_id,
        status: 'delivered',
      };
    case 'conversation.created':
      return ids;
    case 'contact.created':
      return {
        contact_id: ids.contact_id,
        phone,
        name: 'Test Customer',
        user_id: sender.user_id,
        username: null,
        source: 'inbound',
      };
    case 'ticket.created':
    case 'ticket.updated':
      return {
        id: '00000000-0000-4000-8000-000000000004',
        conversation_id: ids.conversation_id,
        contact: { id: ids.contact_id, name: 'Test Customer', phone },
        priority: 'medium',
        status: 'open',
        category: 'other',
        summary: 'This is a test ticket',
        reason: null,
        last_message_text: 'This is a test message',
        message_count: 1,
        alert_sent_at: null,
        alert_error: null,
        resolved_at: null,
        last_message_at: now,
        created_at: now,
        updated_at: now,
        crm_url: null,
        notes: [],
      };
  }
}
