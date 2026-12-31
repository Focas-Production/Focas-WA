// Public API (v1) shape of a message template: what an integration needs
// to pick one and fill it in for POST /api/v1/messages.

import type { MessageTemplate } from '@/types';
import { extractVariableIndices, extractVariableKeys } from '@/lib/whatsapp/template-validators';

/** One value the sender has to supply, and where it goes in `template.params`. */
export type ApiTemplateVariable =
  | { in: 'body'; name: string } // params.body[name]
  | { in: 'header'; name: string } // params.headerText
  | { in: 'header_media'; format: 'image' | 'video' | 'document' } // params.headerMediaUrl
  | { in: 'button'; index: number; text: string }; // params.buttonParams[index]

export interface ApiTemplate {
  name: string;
  language: string;
  category: string;
  body: string;
  variables: ApiTemplateVariable[];
}

/** Mirrors what buildSendComponents refuses to send without. */
function variablesOf(t: MessageTemplate): ApiTemplateVariable[] {
  const out: ApiTemplateVariable[] = [];
  if (t.header_type === 'text') {
    const [name] = extractVariableKeys(t.header_content ?? '');
    if (name) out.push({ in: 'header', name });
  } else if (t.header_type && !t.header_media_url) {
    out.push({ in: 'header_media', format: t.header_type });
  }
  const bodyNames = extractVariableKeys(t.body_text);
  for (const name of bodyNames) out.push({ in: 'body', name });
  (t.buttons ?? []).forEach((b, index) => {
    // A damaged row can lack the url; it must not take the whole list down.
    const urlNeedsValue = b.type === 'URL' && extractVariableIndices(b.url ?? '').length > 0;
    // The login code comes from the body; without a variable there, the button needs it.
    const otpNeedsCode = b.type === 'OTP' && bodyNames.length === 0;
    if (urlNeedsValue || otpNeedsCode) {
      out.push({ in: 'button', index, text: b.text });
    }
  });
  return out;
}

export function serializeTemplate(t: MessageTemplate): ApiTemplate {
  return {
    name: t.name,
    language: t.language || 'en_US',
    category: t.category,
    body: t.body_text,
    variables: variablesOf(t),
  };
}
