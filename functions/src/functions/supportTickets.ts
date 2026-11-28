import { createHash } from 'node:crypto';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { CUSTOMER_CARE_CONTACTS, SUPPORT_TICKET_INBOX } from '@drivx/domain';
import { REGION, RESEND_API_KEY, RESEND_FROM_EMAIL, PUBLIC_ORIGIN, WHATSAPP_ACCESS_TOKEN } from '../lib/config';
import { db, serverTimestamp } from '../lib/admin';
import { failedPrecondition, notFound, parseInput, permissionDenied } from '../lib/errors';
import { requireCustomerCaller, requireDriverCaller, type Caller } from '../lib/guards';
import { deliverInbox } from '../lib/notify';
import { sendWhatsAppText } from '../lib/whatsapp';

type Data = Record<string, unknown>;
const value = (input: unknown, fallback = ''): string => typeof input === 'string' && input.trim() ? input.trim() : fallback;
const escapeHtml = (input: string): string => input.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
const validEmail = (input: string): string | null => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input) ? input : null;

function timestampMillis(input: unknown): number | null {
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (input && typeof input === 'object' && 'toMillis' in input && typeof input.toMillis === 'function') return input.toMillis();
  return null;
}

const supportReplyInput = z.object({
  id: z.string().trim().min(1).max(160),
  role: z.enum(['customer', 'driver']),
  body: z.string().trim().min(2).max(4000),
  requestId: z.string().trim().min(12).max(100).regex(/^[a-zA-Z0-9_-]+$/),
});

/** The app posts replies through Admin SDK after checking ticket ownership and role. */
export async function replySupportTicketForCaller(caller: Caller, raw: unknown): Promise<void> {
  const input = parseInput(supportReplyInput, raw);
  if (input.role === 'customer') requireCustomerCaller(caller);
  else requireDriverCaller(caller);

  const ticketRef = db().doc(`supportTickets/${input.id}`);
  const messageId = `app_${createHash('sha256').update(`${caller.uid}:${input.requestId}`).digest('hex').slice(0, 40)}`;
  const messageRef = ticketRef.collection('messages').doc(messageId);
  await db().runTransaction(async (transaction) => {
    const [ticketSnap, messageSnap] = await Promise.all([
      transaction.get(ticketRef),
      transaction.get(messageRef),
    ]);
    if (!ticketSnap.exists) throw notFound('This support conversation could not be found.');
    const ticket = (ticketSnap.data() ?? {}) as Data;
    if (value(ticket.openedByUid) !== caller.uid || value(ticket.forRole) !== input.role) {
      throw permissionDenied('You can only reply to your own support conversation.');
    }
    if (!['open', 'in_progress', 'awaiting_customer'].includes(value(ticket.status))) {
      throw failedPrecondition('This conversation is resolved. Start a new chat to contact DrivX support again.');
    }
    if (messageSnap.exists) return;
    transaction.create(messageRef, {
      id: messageId,
      ticketId: input.id,
      authorUid: caller.uid,
      authorRole: input.role,
      body: input.body,
      createdAtMs: serverTimestamp(),
    });
    transaction.update(ticketRef, {
      lastCustomerReplyAtMs: serverTimestamp(),
      updatedAtMs: serverTimestamp(),
    });
  });
}

async function auditOnce(id: string, input: Data): Promise<void> {
  try {
    await db().doc(`adminAuditLogs/${id}`).create({ ...input, at: serverTimestamp() });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code !== 6 && code !== 'already-exists') throw error;
  }
}

async function requester(ticket: Data): Promise<{ email: string | null; name: string }> {
  if (value(ticket.channel) === 'whatsapp') {
    return { email: null, name: value(ticket.whatsappPhoneE164, 'WhatsApp user') };
  }
  const uid = value(ticket.openedByUid);
  if (!uid) return { email: null, name: 'DrivX user' };
  const profileCollection = ticket.forRole === 'driver' ? 'driverProfiles' : 'customerProfiles';
  const [profileSnap, userSnap] = await Promise.all([
    db().doc(`${profileCollection}/${uid}`).get(),
    db().doc(`users/${uid}`).get(),
  ]);
  const profile = (profileSnap.data() ?? {}) as Data;
  const user = (userSnap.data() ?? {}) as Data;
  return {
    email: validEmail(value(profile.email, value(user.email))),
    name: value(profile.fullName, value(user.displayName, 'DrivX user')),
  };
}

function suggestion(ticket: Data): { category: string; priority: 'normal' | 'high' | 'urgent' } {
  const content = `${value(ticket.subject)} ${value(ticket.body)}`.toLowerCase();
  if (/accident|unsafe|assault|threat|injur|emergency|police|harass/.test(content)) {
    return { category: 'emergency_follow_up', priority: 'urgent' };
  }
  if (/double charge|charged twice|payment failed|cashfree|refund|wrong charge|commission|fare|overcharg/.test(content)) {
    return { category: /fare|overcharg|commission/.test(content) ? 'fare_dispute' : 'payment', priority: 'high' };
  }
  if (/cancel|cancelled|cancellation/.test(content)) return { category: 'cancellation', priority: 'normal' };
  if (/lost|forgot|left behind|item/.test(content)) return { category: 'lost_item', priority: 'normal' };
  if (/driver|behaviour|behavior|conduct|rude/.test(content)) return { category: 'driver_conduct', priority: 'high' };
  return { category: value(ticket.category, 'trip_issue'), priority: 'normal' };
}

async function sendEmail(input: {
  idempotencyKey: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
  ticketId: string;
}): Promise<void> {
  const deliveryId = createHash('sha256').update(input.idempotencyKey).digest('hex');
  const deliveryRef = db().doc(`supportEmailEvents/${deliveryId}`);
  if ((await deliveryRef.get()).get('status') === 'sent') return;
  const apiKey = RESEND_API_KEY.value();
  const from = RESEND_FROM_EMAIL.value();
  if (!apiKey || !from) throw new Error('Support email is not configured in Firebase Secret Manager.');
  await deliveryRef.set({ ticketId: input.ticketId, recipient: input.to, status: 'sending', updatedAtMs: serverTimestamp() }, { merge: true });
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `drivx-support-${deliveryId}`,
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        subject: input.subject,
        html: input.html,
        text: input.text,
        tags: [{ name: 'event', value: 'support-ticket' }, { name: 'ticket', value: input.ticketId.slice(0, 32) }],
      }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 160) : 'network_error';
    await Promise.all([
      deliveryRef.set({ status: 'failed', error: reason, updatedAtMs: serverTimestamp() }, { merge: true }),
      db().doc(`supportTickets/${input.ticketId}`).set({ lastEmailDeliveryStatus: 'failed', lastEmailRecipient: input.to, lastEmailAtMs: Date.now(), lastEmailError: reason }, { merge: true }),
    ]);
    throw error;
  }
  const result = await response.json().catch(() => ({})) as Data;
  if (!response.ok) {
    const reason = value(result.name, `http_${response.status}`);
    await Promise.all([
      deliveryRef.set({ status: 'failed', error: reason, updatedAtMs: serverTimestamp() }, { merge: true }),
      db().doc(`supportTickets/${input.ticketId}`).set({ lastEmailDeliveryStatus: 'failed', lastEmailRecipient: input.to, lastEmailAtMs: Date.now(), lastEmailError: reason }, { merge: true }),
    ]);
    throw new Error(`Resend rejected DrivX support email (${reason}).`);
  }
  await deliveryRef.set({ status: 'sent', provider: 'resend', providerEmailId: value(result.id) || null, updatedAtMs: serverTimestamp() }, { merge: true });
  await db().doc(`supportTickets/${input.ticketId}`).set({
    lastEmailDeliveryStatus: 'sent',
    lastEmailRecipient: input.to,
    lastEmailAtMs: Date.now(),
    lastEmailError: null,
  }, { merge: true });
}

function mailHtml(title: string, greeting: string, body: string, ticketId: string, role: string, channel = 'app'): string {
  const safeTitle = escapeHtml(title);
  const surface = role === 'driver' ? 'driver' : 'customer';
  const isWhatsApp = channel === 'whatsapp';
  const replyInstruction = isWhatsApp
    ? 'Reply from the Admin support inbox; the response will be sent to the customer on WhatsApp.'
    : 'Reply in the DrivX app to keep the conversation attached to this ticket.';
  const actionUrl = isWhatsApp ? `${PUBLIC_ORIGIN}/admin/support/` : `${PUBLIC_ORIGIN}/${surface}/support/`;
  const actionLabel = isWhatsApp ? 'Open Admin support inbox' : 'Open DrivX support';
  return `<!doctype html><html lang="en"><body style="margin:0;background:#f5f2ed;color:#17191e;font-family:Arial,Helvetica,sans-serif;padding:24px 12px"><main style="max-width:620px;margin:auto;background:#fff;border:1px solid #e1ded8;border-radius:20px;overflow:hidden"><header style="background:#20309a;color:#fff;padding:24px 28px"><div style="font-size:12px;letter-spacing:2px;font-weight:bold">DRIVX</div><h1 style="font-size:22px;margin:16px 0 0">${safeTitle}</h1></header><section style="padding:26px 28px;line-height:1.65"><p>Hi ${escapeHtml(greeting)},</p><p>${body}</p><div style="background:#f5f2ed;border-radius:14px;padding:16px;margin:20px 0"><b>Ticket:</b> ${escapeHtml(ticketId)}<br><b>Account:</b> ${escapeHtml(role)}</div><p>${replyInstruction}</p><p style="font-size:12px;color:#667085">${escapeHtml(CUSTOMER_CARE_CONTACTS.email)} · ${CUSTOMER_CARE_CONTACTS.phones.map((phone) => escapeHtml(phone.label)).join(' · ')}</p><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#2563eb;color:#fff;border-radius:24px;padding:12px 20px;text-decoration:none;font-weight:bold">${actionLabel}</a></section></main></body></html>`;
}

/** Every new ticket reaches the operations inbox and is kept in the live Admin queue. */
export const notifySupportTicketCreated = onDocumentCreated(
  { region: REGION, document: 'supportTickets/{ticketId}', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL], retry: true, cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1 },
  async (event) => {
    const ticket = event.data?.data() as Data | undefined;
    if (!ticket) return;
    const ticketId = event.params.ticketId;
    const suggested = suggestion(ticket);
    await db().doc(`supportTickets/${ticketId}`).set({
      suggestedCategory: suggested.category,
      suggestedPriority: suggested.priority,
      triageVersion: 1,
    }, { merge: true });
    const account = await requester(ticket);
    const reference = value(ticket.bookingReference, value(ticket.bookingId, 'Not linked'));
    const subject = `New DrivX support ticket · ${value(ticket.subject, ticketId)}`;
    const text = [
      `New support ticket ${ticketId}`,
      `From: ${account.name} (${value(ticket.forRole, 'customer')})`,
      `Booking: ${reference}`,
      `Category: ${value(ticket.category, 'trip_issue')} · suggested ${suggested.priority}/${suggested.category}`,
      '',
      value(ticket.subject),
      value(ticket.body),
      '',
      `Admin inbox: ${PUBLIC_ORIGIN}/admin/support/`,
    ].join('\n');
    const body = `A DrivX ${escapeHtml(value(ticket.forRole, 'customer'))} opened a support ticket. The original message is below.<blockquote style="white-space:pre-wrap;border-left:3px solid #2563eb;padding-left:14px;color:#344054">${escapeHtml(value(ticket.body))}</blockquote><p><b>Subject:</b> ${escapeHtml(value(ticket.subject))}<br><b>Booking:</b> ${escapeHtml(reference)}<br><b>Suggested triage:</b> ${escapeHtml(suggested.priority)} · ${escapeHtml(suggested.category)}</p><p><a href="${escapeHtml(`${PUBLIC_ORIGIN}/admin/support/`)}" style="color:#2563eb">Open the Admin support inbox</a></p>`;
    await sendEmail({
      idempotencyKey: `ticket-opened:${event.id}`,
      to: SUPPORT_TICKET_INBOX,
      subject,
      text,
      html: mailHtml('New support ticket', account.name, body, ticketId, value(ticket.forRole, 'customer'), value(ticket.channel)),
      replyTo: account.email,
      ticketId,
    });
    if (value(ticket.channel) !== 'whatsapp') {
      await deliverInbox({
        uid: value(ticket.openedByUid),
        surface: value(ticket.forRole) === 'driver' ? 'driver' : 'customer',
        id: `support_ticket_opened_${ticketId}`,
        type: 'support_reply',
        title: 'Support ticket received',
        body: `Ticket ${ticketId} is open. DrivX support will reply in the app.`,
        route: '/support',
        bookingId: value(ticket.bookingId) || null,
      });
    }
  },
);

/** App replies go to the support inbox; Admin replies return to the user by email and app inbox. */
export const notifySupportTicketMessage = onDocumentCreated(
  { region: REGION, document: 'supportTickets/{ticketId}/messages/{messageId}', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL, WHATSAPP_ACCESS_TOKEN], retry: true, cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1 },
  async (event) => {
    const message = event.data?.data() as Data | undefined;
    if (!message) return;
    const ticketId = event.params.ticketId;
    const ticketSnap = await db().doc(`supportTickets/${ticketId}`).get();
    if (!ticketSnap.exists) return;
    const ticket = (ticketSnap.data() ?? {}) as Data;
    const role = value(message.authorRole);
    const bodyText = value(message.body);
    const ticketSubject = value(ticket.subject, ticketId);
    if (role === 'admin' || role === 'ops') {
      await auditOnce(`support_reply_${event.id}`, {
        actorUid: value(message.authorUid), actorRole: role, action: 'support_ticket_replied',
        targetType: 'support_ticket', targetId: ticketId,
        before: null, after: { messageId: event.params.messageId, status: ticket.status ?? null }, reason: null,
      });
      if (value(ticket.channel) === 'whatsapp') {
        await sendWhatsAppText({
          phoneNumberId: value(ticket.whatsappPhoneNumberId),
          recipientE164: value(ticket.whatsappPhoneE164),
          body: bodyText,
        });
        const linkedUid = value(ticket.openedByUid);
        if (linkedUid && !linkedUid.startsWith('wa_')) {
          await deliverInbox({ uid: linkedUid, id: `support_reply_${event.params.messageId}`, type: 'support_reply', surface: value(ticket.forRole) === 'driver' ? 'driver' : 'customer', title: 'DrivX support replied', body: bodyText.slice(0, 180), route: '/support', bookingId: value(ticket.bookingId) || null });
        }
        return;
      }
      const target = await requester(ticket);
      const email = target.email;
      const subject = `DrivX support replied · ${ticketSubject}`;
      const supportUrl = `${PUBLIC_ORIGIN}/${ticket.forRole === 'driver' ? 'driver' : 'customer'}/support/`;
      const body = `DrivX support replied to your ticket.<blockquote style="white-space:pre-wrap;border-left:3px solid #2563eb;padding-left:14px;color:#344054">${escapeHtml(bodyText)}</blockquote><p><a href="${escapeHtml(supportUrl)}" style="color:#2563eb">Open your support ticket</a></p>`;
      if (email) await sendEmail({ idempotencyKey: `ticket-reply:${event.id}`, to: email, subject, text: `DrivX support replied to ${ticketId}:\n\n${bodyText}`, html: mailHtml('Support replied', target.name, body, ticketId, value(ticket.forRole)), ticketId });
      await deliverInbox({ uid: value(ticket.openedByUid), id: `support_reply_${event.params.messageId}`, type: 'support_reply', surface: value(ticket.forRole) === 'driver' ? 'driver' : 'customer', title: 'DrivX support replied', body: bodyText.slice(0, 180), route: '/support', bookingId: value(ticket.bookingId) || null });
      return;
    }
    const author = value(ticket.channel) === 'whatsapp'
      ? { email: null, name: value(ticket.whatsappPhoneE164, 'WhatsApp user') }
      : await requester({ openedByUid: message.authorUid, forRole: role });
    if (ticket.status === 'awaiting_customer') {
      await db().doc(`supportTickets/${ticketId}`).set({
        status: 'in_progress', updatedAtMs: Date.now(),
        lastAdminActionByUid: 'system', lastAdminActionByRole: 'system', lastAdminActionNote: 'Customer replied to the ticket.',
      }, { merge: true });
    }
    const reference = value(ticket.bookingReference, value(ticket.bookingId, 'Not linked'));
    const subject = `DrivX support reply · ${ticketSubject}`;
    const text = `Reply on ticket ${ticketId} from ${author.name} (${role})\nBooking: ${reference}\n\n${bodyText}\n\n${PUBLIC_ORIGIN}/admin/support/`;
    const body = `A user replied to an open DrivX support ticket.<blockquote style="white-space:pre-wrap;border-left:3px solid #2563eb;padding-left:14px;color:#344054">${escapeHtml(bodyText)}</blockquote><p><b>Booking:</b> ${escapeHtml(reference)}</p><p><a href="${escapeHtml(`${PUBLIC_ORIGIN}/admin/support/`)}" style="color:#2563eb">Reply in the Admin support inbox</a></p>`;
    await sendEmail({ idempotencyKey: `ticket-user-reply:${event.id}`, to: SUPPORT_TICKET_INBOX, subject, text, html: mailHtml('Customer replied', author.name, body, ticketId, role), replyTo: author.email, ticketId });
  },
);

/** Status changes are visible in the app; closing/resolving also sends one email update. */
export const notifySupportTicketStatusChanged = onDocumentUpdated(
  { region: REGION, document: 'supportTickets/{ticketId}', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL], retry: true, cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1 },
  async (event) => {
    const before = event.data?.before.data() as Data | undefined;
    const after = event.data?.after.data() as Data | undefined;
    if (!before || !after || before.status === after.status) return;
    const ticketId = event.params.ticketId;
    const status = value(after.status);
    const statusLabel = status.replace(/_/g, ' ');
    const actorRole = value(after.lastAdminActionByRole);
    const actorUid = value(after.lastAdminActionByUid);
    await auditOnce(`support_status_${event.id}`, {
      actorUid: actorUid || 'system',
      actorRole: actorRole === 'ops' ? 'ops' : actorRole === 'admin' ? 'admin' : 'system',
      action: 'support_ticket_status_changed', targetType: 'support_ticket', targetId: ticketId,
      before: { status: before.status ?? null }, after: { status: after.status ?? null, resolution: after.resolution ?? null },
      reason: value(after.lastAdminActionNote) || null,
    });
    if (value(after.channel) !== 'whatsapp') {
      await deliverInbox({
        uid: value(after.openedByUid),
        surface: value(after.forRole) === 'driver' ? 'driver' : 'customer',
        id: `support_status_${ticketId}_${value(after.updatedAtMs, event.id)}`,
        type: 'support_reply',
        title: `Support ticket ${statusLabel}`,
        body: `Ticket ${ticketId} is now ${statusLabel}.${value(after.resolution) ? ` ${value(after.resolution)}` : ''}`,
        route: '/support',
        bookingId: value(after.bookingId) || null,
      });
    }
    if (status !== 'resolved' && status !== 'closed') return;
    if (value(after.channel) === 'whatsapp') {
      const phoneNumberId = value(after.whatsappPhoneNumberId).replace(/\D/g, '');
      const sender = value(after.whatsappPhoneE164).replace(/\D/g, '');
      if (phoneNumberId && sender) {
        const conversationId = createHash('sha256').update(`${phoneNumberId}:${sender}`).digest('hex');
        const linkRef = db().doc(`whatsappConversationLinks/${conversationId}`);
        await db().runTransaction(async (transaction) => {
          const link = await transaction.get(linkRef);
          // A newly opened conversation may already have replaced this ticket.
          if (link.get('ticketId') !== ticketId) return;
          transaction.set(linkRef, {
            ticketId: null,
            selectedRole: null,
            selectedAccountUid: null,
            updatedAtMs: serverTimestamp(),
          }, { merge: true });
        });
      }
    }
    const target = await requester(after);
    if (!target.email) return;
    const note = value(after.resolution, `Your support ticket is now ${statusLabel}.`);
    await sendEmail({
      idempotencyKey: `ticket-status:${event.id}`,
      to: target.email,
      subject: `DrivX support update · ${value(after.subject, ticketId)}`,
      text: `Your DrivX support ticket ${ticketId} is now ${statusLabel}.\n\n${note}`,
      html: mailHtml(`Ticket ${statusLabel}`, target.name, `<p>${escapeHtml(note)}</p>`, ticketId, value(after.forRole)),
      ticketId,
    });
  },
);

/** Close idle WhatsApp handoff tickets after ten minutes without activity. */
export const closeIdleWhatsAppSupportTickets = onSchedule(
  { region: REGION, schedule: 'every 1 minutes', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 120 },
  async () => {
    const nowMs = Date.now();
    const cutoffMs = nowMs - 10 * 60_000;
    const activeStatuses = ['open', 'in_progress', 'awaiting_customer'];
    const baseQuery = db().collection('supportTickets')
      .where('channel', '==', 'whatsapp')
      .where('status', 'in', activeStatuses)
      .orderBy('updatedAtMs', 'asc');
    // Older tickets may store updatedAtMs as an epoch number; newer tickets
    // use Firestore timestamps. Query both representations to avoid skipping
    // idle conversations during the migration period.
    const [numberRows, timestampRows] = await Promise.all([
      baseQuery.where('updatedAtMs', '<=', cutoffMs).limit(100).get(),
      baseQuery.where('updatedAtMs', '<=', Timestamp.fromMillis(cutoffMs)).limit(100).get(),
    ]);
    const due = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    [...numberRows.docs, ...timestampRows.docs].forEach((row) => due.set(row.id, row));

    for (const candidate of due.values()) {
      const ticketRef = candidate.ref;
      const ticketData = (candidate.data() ?? {}) as Data;
      const phoneNumberId = value(ticketData.whatsappPhoneNumberId).replace(/\D/g, '');
      const sender = value(ticketData.whatsappPhoneE164).replace(/\D/g, '');
      const linkRef = phoneNumberId && sender
        ? db().doc(`whatsappConversationLinks/${createHash('sha256').update(`${phoneNumberId}:${sender}`).digest('hex')}`)
        : null;
      const closed = await db().runTransaction(async (transaction) => {
        const [freshTicket, link] = await Promise.all([
          transaction.get(ticketRef),
          linkRef ? transaction.get(linkRef) : Promise.resolve(null),
        ]);
        if (!freshTicket.exists) return null;
        const current = (freshTicket.data() ?? {}) as Data;
        const lastActivityMs = timestampMillis(current.updatedAtMs);
        if (current.channel !== 'whatsapp'
          || !activeStatuses.includes(value(current.status))
          || lastActivityMs === null
          || lastActivityMs > cutoffMs) return null;
        const language = link?.get('preferredLanguage') === 'hi' ? 'hi' : 'en';
        const closeTime = serverTimestamp();
        transaction.update(ticketRef, {
          status: 'closed',
          automationPaused: false,
          resolvedAtMs: closeTime,
          resolution: 'Automatically closed after 10 minutes without a new message.',
          autoClosedReason: 'idle_10_minutes',
          lastAdminActionByUid: 'system',
          lastAdminActionByRole: 'system',
          lastAdminActionNote: 'Automatically closed after 10 minutes without a new message.',
          updatedAtMs: closeTime,
        });
        if (linkRef && link?.get('ticketId') === freshTicket.id) {
          transaction.set(linkRef, { ticketId: null, selectedRole: null, selectedAccountUid: null, updatedAtMs: closeTime }, { merge: true });
        }
        return {
          phoneNumberId,
          sender,
          language,
          lastInboundAtMs: timestampMillis(link?.get('lastInboundAtMs')),
        };
      });

      // The free-form WhatsApp message window is 24 hours. Keep the database
      // closure even if the scheduler runs after that window; only send a
      // notice when WhatsApp permits it.
      if (closed?.phoneNumberId && closed.sender && closed.lastInboundAtMs !== null
        && nowMs - closed.lastInboundAtMs < 24 * 60 * 60_000) {
        try {
          await sendWhatsAppText({
            phoneNumberId: closed.phoneNumberId,
            recipientE164: `+${closed.sender}`,
            body: closed.language === 'hi'
              ? '10 मिनट से कोई नया संदेश न आने के कारण यह support chat बंद कर दी गई है। नई DrivX assistant chat शुरू करने के लिए Hi भेजें।'
              : 'This support chat was closed after 10 minutes without a new message. Send Hi to start a new DrivX assistant chat.',
          });
        } catch (error) {
          const code = error instanceof Error ? error.message.match(/^whatsapp_[a-z0-9_]+/)?.[0] ?? 'send_failed' : 'send_failed';
          console.error(JSON.stringify({ fn: 'closeIdleWhatsAppSupportTickets', outcome: 'closure_notice_failed', code }));
        }
      }
    }
    if (due.size) console.info(JSON.stringify({ fn: 'closeIdleWhatsAppSupportTickets', outcome: 'sweep_complete', candidates: due.size }));
  },
);
