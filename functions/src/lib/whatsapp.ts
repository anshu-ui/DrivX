import { WHATSAPP_ACCESS_TOKEN } from './config';

type Json = Record<string, unknown>;

/** Meta 132001 means the configured template/language is unavailable. */
export function isWhatsAppTemplateUnavailable(code: string): boolean {
  return /_meta_132001(?:_|$)/.test(code);
}

/** Keep provider diagnostics useful without persisting recipient or message data. */
function providerErrorSuffix(result: Json): string {
  const raw = result.error;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const error = raw as Json;
  const code = Number(error.code);
  const subcode = Number(error.error_subcode);
  const details = [
    Number.isInteger(code) && code > 0 ? `meta_${code}` : '',
    Number.isInteger(subcode) && subcode > 0 ? `sub_${subcode}` : '',
  ].filter(Boolean);
  return details.length ? `_${details.join('_')}` : '';
}

/** Sends one in-window text reply through the registered Cloud API number. */
export async function sendWhatsAppText(input: {
  phoneNumberId: string;
  recipientE164: string;
  body: string;
}): Promise<string | null> {
  const token = WHATSAPP_ACCESS_TOKEN.value();
  const phoneNumberId = input.phoneNumberId.replace(/\D/g, '');
  const to = input.recipientE164.replace(/\D/g, '');
  const body = input.body.trim().slice(0, 4000);
  if (!token || !phoneNumberId || !to || !body) throw new Error('whatsapp_send_not_configured');

  const response = await fetch(`https://graph.facebook.com/v27.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => ({})) as Json;
  if (!response.ok) {
    throw new Error(`whatsapp_send_http_${response.status}${providerErrorSuffix(result)}`);
  }
  const messages = Array.isArray(result.messages) ? result.messages : [];
  const first = messages[0];
  return typeof first === 'object' && first !== null && typeof (first as Json).id === 'string'
    ? (first as Json).id as string
    : null;
}

/** Sends an opt-in marketing notice using a Meta-approved template (never free-form outside 24h). */
export async function sendWhatsAppTemplateText(input: {
  phoneNumberId: string;
  recipientE164: string;
  templateName: string;
  language?: string;
  variables: string[];
}): Promise<string | null> {
  const token = WHATSAPP_ACCESS_TOKEN.value();
  const phoneNumberId = input.phoneNumberId.replace(/\D/g, '');
  const to = input.recipientE164.replace(/\D/g, '');
  const templateName = input.templateName.trim();
  if (!token || !phoneNumberId || !/^\d{10,15}$/.test(to) || !templateName) {
    throw new Error('whatsapp_template_not_configured');
  }
  const response = await fetch(`https://graph.facebook.com/v27.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: input.language?.trim() || 'en' },
        components: [{
          type: 'body',
          parameters: input.variables.slice(0, 2).map((text) => ({ type: 'text', text: text.slice(0, 500) })),
        }],
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => ({})) as Json;
  if (!response.ok) throw new Error(`whatsapp_template_http_${response.status}${providerErrorSuffix(result)}`);
  const messages = Array.isArray(result.messages) ? result.messages : [];
  const first = messages[0];
  return typeof first === 'object' && first !== null && typeof (first as Json).id === 'string'
    ? (first as Json).id as string
    : null;
}

/** Uploads one bounded customer confirmation PDF to Meta and sends it in-window or as an approved document template. */
export async function sendWhatsAppPdf(input: {
  phoneNumberId: string;
  recipientE164: string;
  filename: string;
  pdf: Buffer;
  caption: string;
  templateName?: string;
  templateLanguage?: string;
  templateVariables?: string[];
}): Promise<string | null> {
  const token = WHATSAPP_ACCESS_TOKEN.value();
  const phoneNumberId = input.phoneNumberId.replace(/\D/g, '');
  const to = input.recipientE164.replace(/\D/g, '');
  if (!token || !phoneNumberId || !to || !/^\d{10,15}$/.test(to) || input.pdf.length === 0 || input.pdf.length > 5_000_000) {
    throw new Error('whatsapp_document_not_configured');
  }

  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', 'application/pdf');
  form.set('file', new Blob([new Uint8Array(input.pdf)], { type: 'application/pdf' }), input.filename.slice(0, 120));
  const upload = await fetch(`https://graph.facebook.com/v27.0/${phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  const mediaResult = await upload.json().catch(() => ({})) as Json;
  if (!upload.ok || typeof mediaResult.id !== 'string') throw new Error(`whatsapp_media_http_${upload.status}${providerErrorSuffix(mediaResult)}`);

  const templateName = input.templateName?.trim();
  const payload: Json = templateName ? {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: input.templateLanguage?.trim() || 'en' },
      components: [
        { type: 'header', parameters: [{ type: 'document', document: { id: mediaResult.id, filename: input.filename.slice(0, 120) } }] },
        { type: 'body', parameters: (input.templateVariables ?? []).map((text) => ({ type: 'text', text: text.slice(0, 200) })) },
      ],
    },
  } : {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'document',
    document: { id: mediaResult.id, filename: input.filename.slice(0, 120), caption: input.caption.slice(0, 1024) },
  };
  const response = await fetch(`https://graph.facebook.com/v27.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => ({})) as Json;
  if (!response.ok) throw new Error(`whatsapp_document_send_http_${response.status}${providerErrorSuffix(result)}`);
  const messages = Array.isArray(result.messages) ? result.messages : [];
  const first = messages[0];
  return typeof first === 'object' && first !== null && typeof (first as Json).id === 'string'
    ? (first as Json).id as string
    : null;
}
