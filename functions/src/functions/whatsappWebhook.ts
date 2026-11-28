import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { onRequest } from 'firebase-functions/v2/https';
import { REGION, WHATSAPP_APP_SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN } from '../lib/config';
import { db, serverTimestamp } from '../lib/admin';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function cleanText(value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function textFor(message: JsonObject): string {
  const type = cleanText(message.type, 40);
  if (type === 'text' && isObject(message.text)) return cleanText(message.text.body);
  if (type === 'button' && isObject(message.button)) return cleanText(message.button.text);
  if (type === 'interactive' && isObject(message.interactive)) {
    const interactive = message.interactive;
    if (isObject(interactive.button_reply)) return cleanText(interactive.button_reply.title);
    if (isObject(interactive.list_reply)) return cleanText(interactive.list_reply.title);
  }
  return '';
}

function providerTimestampMs(value: unknown): number | null {
  const seconds = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : null;
}

async function saveIncomingMessage(input: {
  message: JsonObject;
  phoneNumberId: string | null;
  businessAccountId: string | null;
}): Promise<'saved' | 'duplicate' | 'ignored'> {
  const messageId = cleanText(input.message.id, 200);
  const sender = cleanText(input.message.from, 40).replace(/\D/g, '');
  if (!messageId || !sender) return 'ignored';

  // The provider's message id is the idempotency key. Store the raw phone and
  // text only in this server-only collection; never write message contents to
  // logs or expose them through client Firestore rules.
  const documentId = createHash('sha256').update(messageId).digest('hex');
  const ref = db().collection('whatsappInboundMessages').doc(documentId);
  const body = textFor(input.message);
  const messageType = cleanText(input.message.type, 40) || 'unknown';
  const inboundAtMs = providerTimestampMs(input.message.timestamp) ?? Date.now();
  const record = {
    provider: 'meta_cloud_api',
    providerMessageId: messageId,
    senderPhoneE164: `+${sender}`,
    phoneNumberId: input.phoneNumberId,
    businessAccountId: input.businessAccountId,
    messageType,
    body,
    providerTimestampMs: inboundAtMs,
    receivedAtMs: serverTimestamp(),
    processingStatus: 'queued',
  };

  try {
    await ref.create(record);
    await saveConversationWindow(sender, input.phoneNumberId, inboundAtMs);
    return 'saved';
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === 6 || code === 'already-exists') {
      await saveConversationWindow(sender, input.phoneNumberId, inboundAtMs);
      return 'duplicate';
    }
    throw error;
  }
}

async function saveConversationWindow(sender: string, phoneNumberId: string | null, inboundAtMs: number): Promise<void> {
  if (!phoneNumberId) return;
  const conversationKey = createHash('sha256').update(`${phoneNumberId}:${sender}`).digest('hex');
  const ref = db().doc(`whatsappConversationLinks/${conversationKey}`);
  await db().runTransaction(async (transaction) => {
    const existing = await transaction.get(ref);
    const previous = Number(existing.get('lastInboundAtMs') ?? 0);
    transaction.set(ref, {
      senderPhoneE164: `+${sender}`,
      phoneNumberId,
      ...(inboundAtMs > previous ? { lastInboundAtMs: inboundAtMs } : {}),
      updatedAtMs: serverTimestamp(),
    }, { merge: true });
  });
}

/**
 * Meta WhatsApp Cloud API callback.
 *
 * GET performs Meta's verify-token challenge. POST checks Meta's HMAC over the
 * exact raw request bytes, then stores inbound messages idempotently for the
 * support/AI processor.
 */
export const whatsappWebhook = onRequest(
  {
    region: REGION,
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 2,
    timeoutSeconds: 30,
    secrets: [WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET],
  },
  async (req, res) => {
    if (req.method === 'GET') {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];
      const expected = WHATSAPP_WEBHOOK_VERIFY_TOKEN.value();
      if (mode !== 'subscribe' || typeof token !== 'string' || !expected || !safeEqual(token, expected)) {
        res.status(403).type('text/plain').send('Webhook verification failed');
        return;
      }
      res.status(200).type('text/plain').send(typeof challenge === 'string' ? challenge : '');
      return;
    }

    if (req.method !== 'POST') {
      res.set('Allow', 'GET, POST').status(405).type('json').send({ error: 'method_not_allowed' });
      return;
    }

    const appSecret = WHATSAPP_APP_SECRET.value();
    if (!appSecret) {
      res.status(503).type('json').send({ error: 'whatsapp_webhook_not_configured' });
      return;
    }

    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody ?? ''));
    if (rawBody.length === 0 || rawBody.length > 1_000_000) {
      res.status(400).type('json').send({ error: 'invalid_payload_size' });
      return;
    }

    const signature = req.header('x-hub-signature-256') ?? '';
    const expectedSignature = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
    if (!safeEqual(signature, expectedSignature)) {
      res.status(401).type('json').send({ error: 'invalid_signature' });
      return;
    }

    let payload: JsonObject;
    try {
      const parsed: unknown = JSON.parse(rawBody.toString('utf8'));
      if (!isObject(parsed)) throw new Error('not_an_object');
      payload = parsed;
    } catch {
      res.status(400).type('json').send({ error: 'invalid_json' });
      return;
    }

    if (payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
      res.status(400).type('json').send({ error: 'invalid_whatsapp_event' });
      return;
    }

    let saved = 0;
    let duplicates = 0;
    let ignored = 0;
    let examined = 0;
    for (const entry of payload.entry.slice(0, 25)) {
      if (!isObject(entry) || !Array.isArray(entry.changes)) continue;
      const businessAccountId = cleanText(entry.id, 100) || null;
      for (const change of entry.changes.slice(0, 25)) {
        if (examined >= 100) break;
        if (!isObject(change) || change.field !== 'messages' || !isObject(change.value)) continue;
        const value = change.value;
        const metadata = isObject(value.metadata) ? value.metadata : {};
        const phoneNumberId = cleanText(metadata.phone_number_id, 100) || null;
        const messages = Array.isArray(value.messages) ? value.messages.slice(0, 100) : [];
        for (const candidate of messages) {
          if (examined >= 100) break;
          examined += 1;
          if (!isObject(candidate)) { ignored += 1; continue; }
          const outcome = await saveIncomingMessage({ message: candidate, phoneNumberId, businessAccountId });
          if (outcome === 'saved') saved += 1;
          else if (outcome === 'duplicate') duplicates += 1;
          else ignored += 1;
        }
      }
      if (examined >= 100) break;
    }

    // Keep logs free of customer phone numbers and message content.
    console.info(JSON.stringify({ fn: 'whatsappWebhook', outcome: 'accepted', saved, duplicates, ignored }));
    res.status(200).type('json').send({ received: true });
  },
);
