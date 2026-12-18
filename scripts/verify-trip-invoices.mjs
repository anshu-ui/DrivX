/**
 * Exercises completed-trip invoice creation, email idempotency, and admin ZIP export
 * against the local Firebase emulators. Meta and Resend are mocked; no real messages are sent.
 *
 *   npm run emulators
 *   npm run verify:trip-invoices
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

const projectId = 'demo-drivx-invoice-test';
const host = process.env.FIREBASE_EMULATOR_HOST ?? '127.0.0.1';
const firestorePort = Number(process.env.FIRESTORE_EMULATOR_PORT ?? 8080);
const storagePort = Number(process.env.STORAGE_EMULATOR_PORT ?? 9199);
process.env.GCLOUD_PROJECT = projectId;
process.env.GCP_PROJECT = projectId;
process.env.FIRESTORE_EMULATOR_HOST = `${host}:${firestorePort}`;
process.env.FIREBASE_STORAGE_EMULATOR_HOST = `${host}:${storagePort}`;
process.env.RESEND_API_KEY = 'local-invoice-test-key';
process.env.RESEND_FROM_EMAIL = 'invoices@example.test';
process.env.WHATSAPP_ACCESS_TOKEN = 'local-whatsapp-test-token';
process.env.WHATSAPP_PHONE_NUMBER_ID = '19999999999';
process.env.WHATSAPP_CUSTOMER_INVOICE_TEMPLATE_NAME = 'drivx_customer_trip_invoice_test';
process.env.WHATSAPP_DRIVER_INVOICE_TEMPLATE_NAME = 'drivx_driver_trip_statement_test';
process.env.WHATSAPP_TRIP_UPDATE_TEMPLATE_NAME = 'DISABLED';

const resendRequests = [];
const whatsappRequests = [];
const uploadedWhatsAppPdfs = new Map();
let rejectNextWhatsAppTemplate = false;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith('https://api.resend.com/emails')) {
    const payload = JSON.parse(String(init?.body ?? '{}'));
    resendRequests.push(payload);
    assert.equal(payload.attachments?.length, 1, 'invoice email must include exactly one PDF');
    assert.equal(payload.attachments[0].content_type, 'application/pdf');
    return new Response(JSON.stringify({ id: `local-email-${resendRequests.length}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.startsWith('https://graph.facebook.com/v27.0/19999999999/media')) {
    const form = init?.body;
    assert.ok(form instanceof FormData, 'WhatsApp PDF upload uses multipart form data');
    const file = form.get('file');
    assert.ok(file instanceof Blob, 'WhatsApp PDF upload contains the generated PDF');
    const mediaId = `local-media-${uploadedWhatsAppPdfs.size + 1}`;
    uploadedWhatsAppPdfs.set(mediaId, Buffer.from(await file.arrayBuffer()));
    return new Response(JSON.stringify({ id: mediaId }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.startsWith('https://graph.facebook.com/v27.0/19999999999/messages')) {
    const payload = JSON.parse(String(init?.body ?? '{}'));
    if (rejectNextWhatsAppTemplate && payload.type === 'template') {
      rejectNextWhatsAppTemplate = false;
      return new Response(JSON.stringify({ error: { code: 132001 } }), { status: 404 });
    }
    whatsappRequests.push(payload);
    return new Response(JSON.stringify({ messages: [{ id: `local-whatsapp-${whatsappRequests.length}` }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return nativeFetch(input, init);
};

const { initializeApp, deleteApp } = await import('firebase-admin/app');
const app = initializeApp({ projectId, storageBucket: `${projectId}.appspot.com` });
const {
  sendTripCompletionInvoices,
  getTripInvoiceDownloadUrlForCaller,
  getTripInvoiceArchiveForCaller,
  retryWhatsAppTripInvoiceDeliveries,
} = await import('../functions/lib/lib/tripInvoices.js');
const { sendWhatsAppTripUpdate, retryWhatsAppTripUpdates } = await import('../functions/lib/lib/whatsappTripUpdates.js');
const { buildCustomerAssignmentPdf, buildDriverAssignmentPdf } = await import('../functions/lib/lib/bookingAssignmentEmail.js');
const { getFirestore } = await import('firebase-admin/firestore');
const { getStorage } = await import('firebase-admin/storage');
const db = getFirestore(app);
const bucket = getStorage(app).bucket();
const storageFilePrototype = Object.getPrototypeOf(bucket.file('trip-invoices/audit-placeholder'));
storageFilePrototype.getSignedUrl = async function () { return [`https://storage.example.test/${this.name}`, {}]; };
const saveStorageFile = storageFilePrototype.save;
const bookingId = `invoice-audit-${randomUUID()}`;
const customerUid = `invoice-customer-${randomUUID()}`;
const driverUid = `invoice-driver-${randomUUID()}`;
const customerEmail = `${customerUid}@example.test`;
const driverEmail = `${driverUid}@example.test`;
const customerPath = `trip-invoices/${bookingId}`;
const issuer = { businessName: '', gstin: '', address: 'New Delhi, India' };
const fare = {
  currency: 'INR',
  items: [{ key: 'slab_fare', label: 'Trip fare', amountPaise: 100_000 }],
  subtotalPaise: 100_000,
  taxPaise: 5_000,
  totalPaise: 105_000,
};
const booking = {
  status: 'completed',
  customerUid,
  assignedDriverUid: driverUid,
  whatsappUpdatesOptIn: true,
  reference: 'DRX-AUDIT1',
  pickup: { label: 'Gurugram, Haryana', state: 'Haryana' },
  destination: { label: 'Faridabad, Haryana', state: 'Haryana' },
  scheduledForMs: Date.now(),
  tripStartedAtMs: Date.now() - 3_600_000,
  completedAtMs: Date.now(),
  actualDistanceMeters: 18_500,
  actualDurationSeconds: 3_600,
  serviceTypeId: 'chauffeur_own_car',
  customerTaxDetails: { businessName: 'Audit Buyer Pvt Ltd', gstin: '07AABCU9603R1ZM' },
  driver: { vehicle: { make: 'Toyota', model: 'Innova', plate: 'DL01AB1234' } },
  finalFare: fare,
  commission: {
    rate: 0.13,
    gstRate: 0.18,
    fareTaxRate: 0.05,
    fareTaxPaise: 5_000,
    gstType: 'intra_state',
    tdsRate: 0,
    tdsBasePaise: 0,
    tdsPaise: 0,
    commissionablePaise: 100_000,
    basePaise: 13_000,
    gstPaise: 2_340,
    totalPaise: 20_340,
  },
};

try {
  await Promise.all([
    db.doc(`bookings/${bookingId}`).set({ customerUid, assignedDriverUid: driverUid, status: 'completed' }),
    db.doc(`customerProfiles/${customerUid}`).set({ fullName: 'Invoice Customer', email: customerEmail }),
    db.doc(`users/${customerUid}`).set({ displayName: 'Invoice Customer', email: customerEmail, phoneNumberE164: '+919999900001' }),
    db.doc(`driverProfiles/${driverUid}`).set({ fullName: 'Invoice Driver', email: driverEmail, phoneE164: '+919999900002', whatsappUpdatesOptIn: true }),
    db.doc(`users/${driverUid}`).set({ displayName: 'Invoice Driver', email: driverEmail, phoneNumberE164: '+919999900002' }),
    db.doc('appConfig/invoice').set(issuer),
  ]);

  storageFilePrototype.save = async function () { throw new Error('simulated temporary storage failure'); };
  try {
    await assert.rejects(() => sendTripCompletionInvoices(bookingId, booking), /simulated temporary storage failure/);
  } finally {
    storageFilePrototype.save = saveStorageFile;
  }
  const pendingInvoice = await db.doc(`tripInvoices/${bookingId}`).get();
  assert.equal(pendingInvoice.get('pdfStatus'), 'pending', 'a storage failure leaves a recoverable invoice row');
  assert.equal(pendingInvoice.get('customer.emailStatus'), 'pending');
  assert.match(pendingInvoice.get('customer.storagePath'), /^trip-invoices\//);
  await assert.rejects(
    () => getTripInvoiceDownloadUrlForCaller({ uid: customerUid, claims: { admin: false, ops: false } }, { bookingId, side: 'customer' }),
    /still being prepared/,
  );

  await sendTripCompletionInvoices(bookingId, booking);
  const invoiceRef = db.doc(`tripInvoices/${bookingId}`);
  const first = await invoiceRef.get();
  assert.ok(first.exists, 'invoice record is created for the completed booking');
  const invoice = first.data();
  assert.match(invoice.customerInvoiceNumber, /^DRX-C-\d{2}-\d{2}-\d{6}$/);
  assert.match(invoice.driverInvoiceNumber, /^DRX-D-\d{2}-\d{2}-\d{6}$/);
  assert.equal(invoice.customerEmail, customerEmail);
  assert.equal(invoice.driverEmail, driverEmail);
  assert.equal(invoice.customerTaxDetails.businessName, 'Audit Buyer Pvt Ltd');
  assert.equal(invoice.issuer.businessName, 'DRIVX MOBILITY AND TECHNOLOGY INDIA PRIVATE LIMITED');
  assert.equal(invoice.issuer.gstin, '06AANCD3283E1ZN');
  assert.equal(invoice.settlement.totalDuePaise, 20_340);
  assert.equal(invoice.pdfStatus, 'ready');
  assert.equal(invoice.emailStatus, 'sent');
  assert.equal(resendRequests.length, 2, 'one customer and one driver email are sent');
  assert.equal(whatsappRequests.length, 2, 'one customer and one driver WhatsApp invoice are sent');
  assert.equal(uploadedWhatsAppPdfs.size, 2, 'both invoice PDFs are uploaded to WhatsApp');
  assert.notEqual(resendRequests[0].to[0], resendRequests[1].to[0]);
  assert.deepEqual(
    whatsappRequests.map((message) => message.to).sort(),
    ['919999900001', '919999900002'],
    'customer and driver invoices go to their own WhatsApp numbers',
  );
  for (const message of whatsappRequests) {
    assert.equal(message.type, 'template', 'out-of-window WhatsApp invoices use approved document templates');
    const header = message.template.components.find((component) => component.type === 'header');
    const mediaId = header?.parameters?.[0]?.document?.id;
    const pdf = uploadedWhatsAppPdfs.get(mediaId);
    assert.ok(pdf?.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'), 'WhatsApp attachment is a generated PDF');
  }
  const customerEmailMessage = resendRequests.find((message) => message.tags?.some((tag) => tag.value === 'trip-invoice-customer'));
  const driverEmailMessage = resendRequests.find((message) => message.tags?.some((tag) => tag.value === 'trip-invoice-driver'));
  assert.equal(customerEmailMessage?.to[0], customerEmail, 'customer invoice email goes to the customer');
  assert.match(customerEmailMessage?.html ?? '', /CUSTOMER TRIP INVOICE/);
  assert.equal(driverEmailMessage?.to[0], driverEmail, 'driver settlement email goes to the driver');
  assert.match(driverEmailMessage?.html ?? '', /DRIVER SETTLEMENT/);
  const customerWhatsApp = whatsappRequests.find((message) => message.to === '919999900001');
  const driverWhatsApp = whatsappRequests.find((message) => message.to === '919999900002');
  assert.equal(customerWhatsApp?.template?.name, 'drivx_customer_trip_invoice_test');
  assert.equal(driverWhatsApp?.template?.name, 'drivx_driver_trip_statement_test');

  const customerDownload = await getTripInvoiceDownloadUrlForCaller({ uid: customerUid, claims: { admin: false, ops: false } }, { bookingId, side: 'customer' });
  const driverDownload = await getTripInvoiceDownloadUrlForCaller({ uid: driverUid, claims: { admin: false, ops: false } }, { bookingId, side: 'driver' });
  assert.match(customerDownload.url, /trip-invoices/);
  assert.match(driverDownload.url, /trip-invoices/);
  await assert.rejects(() => getTripInvoiceDownloadUrlForCaller({ uid: 'other-user', claims: { admin: false, ops: false } }, { bookingId, side: 'customer' }), /only download your own/);

  for (const side of ['customer', 'driver']) {
    const stored = await bucket.file(invoice[side].storagePath).download();
    const pdf = stored[0];
    assert.ok(pdf.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'), `${side} PDF has a valid PDF header`);
    const email = resendRequests.find((message) => message.tags?.some((tag) => tag.value === `trip-invoice-${side}`));
    assert.ok(Buffer.from(email.attachments[0].content, 'base64').equals(pdf), `${side} email contains the archived PDF`);
    const whatsAppRecipient = side === 'customer' ? '919999900001' : '919999900002';
    const whatsAppInvoice = whatsappRequests.find((message) => message.to === whatsAppRecipient);
    const whatsAppMediaId = whatsAppInvoice?.template?.components
      .find((component) => component.type === 'header')?.parameters?.[0]?.document?.id;
    assert.ok(uploadedWhatsAppPdfs.get(whatsAppMediaId)?.equals(pdf), `${side} WhatsApp attachment exactly matches the archived invoice PDF`);
    const body = pdf.toString('latin1');
    assert.ok(body.includes(side === 'customer' ? 'CUSTOMER TRIP INVOICE' : 'DRIVER SETTLEMENT INVOICE'));
    assert.ok(body.includes('DRX-AUDIT1'), `${side} PDF contains the booking reference`);
    assert.ok(body.includes(bookingId), `${side} PDF contains the booking ID`);
    assert.ok(body.includes('DRIVX MOBILITY AND TECHNOLOGY INDIA PRIVATE LIMITED'), `${side} PDF contains the registered issuer name`);
    assert.ok(body.includes('06AANCD3283E1ZN'), `${side} PDF contains the registered issuer GSTIN`);
    assert.ok(body.includes('Gurugram') && body.includes('Faridabad'), `${side} PDF contains the route`);
    if (side === 'customer') assert.ok(body.includes('07AABCU9603R1ZM'), 'customer PDF includes buyer GSTIN');
    assert.ok(body.includes('Taxable fare subtotal'), `${side} PDF labels the taxable base clearly`);
    assert.ok(body.includes('CGST on fare at 2.5%') && body.includes('SGST on fare at 2.5%'), `${side} PDF splits same-state fare GST`);
    assert.ok(!body.includes('TDS'), `${side} PDF does not show TDS`);
    if (side === 'driver') {
      assert.ok(body.includes('CGST on commission at 9%') && body.includes('SGST on commission at 9%'), 'driver PDF splits commission GST');
      assert.ok(body.includes('Total driver remittance to DrivX'));
    }
  }

  await sendTripCompletionInvoices(bookingId, booking);
  const second = await invoiceRef.get();
  assert.equal(second.data().customerInvoiceNumber, invoice.customerInvoiceNumber, 'retry reuses invoice numbers');
  assert.equal(resendRequests.length, 2, 'retry does not send duplicate emails');
  assert.equal(whatsappRequests.length, 2, 'retry does not send duplicate WhatsApp invoices');

  // Simulate an older immutable archive whose rendering differs from today's.
  // A delivery retry must attach those archived bytes, even after a renderer change.
  const archivedFile = bucket.file(invoice.customer.storagePath);
  const [originalArchive] = await archivedFile.download();
  const olderArchive = Buffer.concat([originalArchive, Buffer.from('\n% archived rendering\n')]);
  await archivedFile.save(olderArchive, { resumable: false, metadata: { contentType: 'application/pdf' } });
  const customerDeliveryId = createHash('sha256').update(`trip-invoice:${bookingId}:customer`).digest('hex');
  await db.doc(`emailDeliveryEvents/${customerDeliveryId}`).set({ status: 'failed' }, { merge: true });
  await sendTripCompletionInvoices(bookingId, booking);
  assert.equal(resendRequests.length, 3, 'only the failed email is retried');
  assert.ok(Buffer.from(resendRequests[2].attachments[0].content, 'base64').equals(olderArchive), 'retry sends the immutable archived PDF');

  const tripBooking = { ...booking, status: 'driver_en_route', reference: 'DRX-WA-RETRY', whatsappUpdatesOptIn: true };
  await db.doc(`bookings/${bookingId}`).set(tripBooking, { merge: true });
  await sendWhatsAppTripUpdate({
    bookingId,
    stateKey: 'driver_en_route_audit',
    side: 'customer',
    booking: tripBooking,
    body: 'Your DrivX driver is on the way to pickup for booking DRX-WA-RETRY.',
  });
  const tripEventId = createHash('sha256').update(`trip-update:${bookingId}:driver_en_route_audit:customer`).digest('hex');
  const tripEventRef = db.doc(`whatsappTripUpdateEvents/${tripEventId}`);
  assert.equal((await tripEventRef.get()).get('status'), 'awaiting_approved_template', 'out-of-window trip updates wait for a Utility template');

  const conversationId = createHash('sha256').update('19999999999:919999900001').digest('hex');
  await db.doc(`whatsappConversationLinks/${conversationId}`).set({ lastInboundAtMs: Date.now() });
  await tripEventRef.set({ retryAfterMs: 0 }, { merge: true });
  await retryWhatsAppTripUpdates();
  assert.equal((await tripEventRef.get()).get('status'), 'sent', 'the retry sends when a WhatsApp service window opens');
  assert.equal(whatsappRequests.length, 3, 'the waiting status update is delivered once');
  assert.equal(whatsappRequests[2].type, 'text', 'an open customer service window uses a WhatsApp text');
  assert.match(whatsappRequests[2].text.body, /driver is on the way/);

  await sendWhatsAppTripUpdate({
    bookingId,
    stateKey: 'driver_en_route_opted_out_audit',
    side: 'customer',
    booking: { ...tripBooking, whatsappUpdatesOptIn: false },
    body: 'This must not be sent without trip-message opt-in.',
  });
  const optedOutId = createHash('sha256').update(`trip-update:${bookingId}:driver_en_route_opted_out_audit:customer`).digest('hex');
  assert.equal((await db.doc(`whatsappTripUpdateEvents/${optedOutId}`).get()).get('status'), 'skipped_no_whatsapp_opt_in');
  assert.equal(whatsappRequests.length, 3, 'WhatsApp is not sent if the customer has not opted in');

  const driverWhatsAppId = createHash('sha256').update(`trip-invoice-whatsapp:${bookingId}:driver`).digest('hex');
  const driverWhatsAppRef = db.doc(`whatsappTripInvoiceDeliveryEvents/${driverWhatsAppId}`);
  await driverWhatsAppRef.set({ status: 'failed', retryAfterMs: 0 }, { merge: true });
  rejectNextWhatsAppTemplate = true;
  await sendTripCompletionInvoices(bookingId, booking);
  const waitingInvoice = await driverWhatsAppRef.get();
  assert.equal(waitingInvoice.get('status'), 'awaiting_approved_template', 'Meta 132001 waits for approval');
  assert.ok(waitingInvoice.get('retryAfterMs') > Date.now(), 'template failures are backed off');
  await driverWhatsAppRef.set({ retryAfterMs: 0 }, { merge: true });
  await retryWhatsAppTripInvoiceDeliveries();
  assert.equal((await driverWhatsAppRef.get()).get('status'), 'sent', 'an approved template can be retried');

  const archive = await getTripInvoiceArchiveForCaller(
    { uid: 'invoice-admin', claims: { admin: true, ops: false } },
    { side: 'customer', bookingIds: [bookingId] },
  );
  const zip = Buffer.from(archive.zipBase64, 'base64');
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'admin archive is a ZIP file');
  assert.ok(zip.includes(Buffer.from('DRX-AUDIT1')), 'archive contains the invoice PDF and trip reference');
  const unicodeBookingId = `invoice-unicode-${randomUUID()}`;
  try {
    const unicodeBooking = {
      ...booking, reference: 'DRX-UNICODE', whatsappUpdatesOptIn: false,
      pickup: { label: 'सेक्टर 56, गुरुग्राम, हरियाणा '.repeat(12), state: 'Haryana' },
      destination: { label: 'અમદાવાદ, ગુજરાત', state: 'Gujarat' },
      driver: { ...booking.driver, uid: driverUid, fullName: 'श्रीकांत शर्मा' },
      customerContact: { uid: customerUid, fullName: 'अमित चौहान', phoneE164: '+919999900001' },
      estimate: fare,
    };
    await Promise.all([
      db.doc(`customerProfiles/${customerUid}`).set({ fullName: 'अमित चौहान' }, { merge: true }),
      db.doc(`driverProfiles/${driverUid}`).set({ fullName: 'श्रीकांत शर्मा', whatsappUpdatesOptIn: false }, { merge: true }),
      db.doc(`bookings/${unicodeBookingId}`).set(unicodeBooking),
    ]);
    const assignment = { ...unicodeBooking, status: 'assigned' };
    for (const pdf of await Promise.all([
      buildCustomerAssignmentPdf(unicodeBookingId, assignment), buildDriverAssignmentPdf(unicodeBookingId, assignment),
    ])) {
      assert.ok(pdf?.includes(Buffer.from('/FontFile2')), 'booking PDFs embed fonts for Indian scripts');
      assert.ok(pdf?.includes(Buffer.from('/ToUnicode')), 'booking PDFs provide Unicode maps');
    }
    await sendTripCompletionInvoices(unicodeBookingId, unicodeBooking);
    const unicodeInvoice = (await db.doc(`tripInvoices/${unicodeBookingId}`).get()).data();
    assert.equal(unicodeInvoice.pdfStatus, 'ready');
    for (const side of ['customer', 'driver']) {
      const [pdf] = await bucket.file(unicodeInvoice[side].storagePath).download();
      assert.ok(pdf.includes(Buffer.from('/FontFile2')), `${side} invoice embeds fonts`);
      const email = resendRequests.find((message) => message.tags?.some((tag) => tag.value === `trip-invoice-${side}`) &&
        Buffer.from(message.attachments[0].content, 'base64').equals(pdf));
      assert.ok(email, `${side} Unicode invoice email contains the exact archived PDF`);
    }
  } finally {
    const row = await db.doc(`tripInvoices/${unicodeBookingId}`).get();
    await Promise.all(['customer', 'driver'].map(async (side) => {
      const path = row.get(`${side}.storagePath`);
      if (typeof path === 'string') await bucket.file(path).delete({ ignoreNotFound: true }).catch(() => {});
    }));
    await Promise.all([
      row.ref.delete(), db.doc(`bookings/${unicodeBookingId}`).delete(),
      db.collection('emailDeliveryEvents').where('bookingId', '==', unicodeBookingId).get()
        .then((rows) => Promise.all(rows.docs.map((event) => event.ref.delete()))),
      db.collection('whatsappTripInvoiceDeliveryEvents').where('bookingId', '==', unicodeBookingId).get()
        .then((rows) => Promise.all(rows.docs.map((event) => event.ref.delete()))),
    ]);
  }
  console.log('Invoice/WhatsApp audit passed: customer and driver PDFs, exact archived-PDF match, GST/settlement rows, opted-in template delivery, trip-update retry, opt-out gating, idempotent retry, admin ZIP export.');
} finally {
  const invoice = await db.doc(`tripInvoices/${bookingId}`).get();
  const paths = ['customer', 'driver']
    .map((side) => invoice.get(`${side}.storagePath`))
    .filter((value) => typeof value === 'string');
  await Promise.all(paths.map((storagePath) => bucket.file(storagePath).delete({ ignoreNotFound: true }).catch(() => {})));
  await Promise.all([
    db.doc(`bookings/${bookingId}`).delete().catch(() => {}),
    invoice.ref.delete().catch(() => {}),
    db.doc(`customerProfiles/${customerUid}`).delete().catch(() => {}),
    db.doc(`users/${customerUid}`).delete().catch(() => {}),
    db.doc(`driverProfiles/${driverUid}`).delete().catch(() => {}),
    db.doc(`users/${driverUid}`).delete().catch(() => {}),
    db.doc(`appConfig/invoice`).delete().catch(() => {}),
    ...['customer', 'driver'].map((side) => db.collection('emailDeliveryEvents')
      .where('bookingId', '==', bookingId).where('invoiceSide', '==', side).get()
      .then((snapshot) => Promise.all(snapshot.docs.map((row) => row.ref.delete())))),
    db.collection('whatsappTripUpdateEvents').where('bookingId', '==', bookingId).get()
      .then((snapshot) => Promise.all(snapshot.docs.map((row) => row.ref.delete()))),
    db.collection('whatsappTripInvoiceDeliveryEvents').where('bookingId', '==', bookingId).get()
      .then((snapshot) => Promise.all(snapshot.docs.map((row) => row.ref.delete()))),
    db.doc(`whatsappConversationLinks/${createHash('sha256').update('19999999999:919999900001').digest('hex')}`).delete().catch(() => {}),
  ]);
  await deleteApp(app);
  globalThis.fetch = nativeFetch;
}
