import { randomUUID } from 'node:crypto';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { z } from 'zod';
import { bucket, db, epochMs, serverTimestamp } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION } from '../lib/config';
import { requireAuth, requireVerifiedDriver, requireVerifiedDriverCaller, type Caller } from '../lib/guards';

const id = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const phase = z.enum(['pickup', 'dropoff']);
const inputSchema = z.object({ bookingId: id, phase, imageBase64: z.string().min(10).max(2_800_000), note: z.string().trim().max(300).optional() });
const viewSchema = z.object({ bookingId: id });
const photoSchema = viewSchema.extend({ phase });
const RETENTION_MS = 30 * 86_400_000;
const MAX_BYTES = 2_000_000;
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpsError('invalid-argument', 'Invalid trip condition report.');
  return result.data;
}
function imageType(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function mayUpload(status: unknown, which: 'pickup' | 'dropoff') {
  return which === 'pickup' ? ['driver_arrived', 'trip_started', 'in_progress'].includes(String(status))
    : ['trip_started', 'in_progress', 'destination_reached', 'completed'].includes(String(status));
}
export async function submitTripConditionForCaller(caller: Caller, raw: unknown) {
  requireVerifiedDriverCaller(caller);
  const input = parse(inputSchema, raw);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input.imageBase64)) throw new HttpsError('invalid-argument', 'Invalid image encoding.');
  const bytes = Buffer.from(input.imageBase64, 'base64');
  const contentType = imageType(bytes);
  if (!contentType || bytes.length > MAX_BYTES) throw new HttpsError('invalid-argument', 'Use a JPEG, PNG or WebP image under 2 MB.');
  const bookingRef = db().doc('bookings/' + input.bookingId);
  const reportRef = db().doc('tripConditionReports/' + input.bookingId);
  const path = 'trip-condition/' + input.bookingId + '/' + input.phase + '-' + randomUUID();
  const now = Date.now();
  // Claim a unique slot before writing a private object. Expired claims may be retried.
  await db().runTransaction(async (tx) => {
    const [booking, report] = await Promise.all([tx.get(bookingRef), tx.get(reportRef)]);
    const b = booking.data() ?? {};
    if (!booking.exists || b.assignedDriverUid !== caller.uid) throw new HttpsError('permission-denied', 'This trip is not assigned to you.');
    if (b.conditionReportOptIn !== true) throw new HttpsError('failed-precondition', 'The customer did not opt in to a condition report.');
    if (!mayUpload(b.status, input.phase)) throw new HttpsError('failed-precondition', 'This report phase is not available yet.');
    const previous = report.get(input.phase) as { state?: string; atMs?: number } | undefined;
    if (previous?.state === 'ready' || (previous?.state === 'uploading' && Number(previous.atMs ?? 0) > now - 10 * 60_000)) {
      throw new HttpsError('already-exists', 'A photo has already been recorded for this phase.');
    }
    tx.set(reportRef, { bookingId: input.bookingId, expiresAtMs: Number(report.get('expiresAtMs') ?? now + RETENTION_MS),
      [input.phase]: { state: 'uploading', path, atMs: now }, updatedAtMs: serverTimestamp() }, { merge: true });
  });
  const file = bucket().file(path);
  try {
    await file.save(bytes, { resumable: false, metadata: { contentType, cacheControl: 'private, no-store' } });
    await db().runTransaction(async (tx) => {
      const [booking, report] = await Promise.all([tx.get(bookingRef), tx.get(reportRef)]);
      const claim = report.get(input.phase) as { path?: string } | undefined;
      const b = booking.data() ?? {};
      if (!booking.exists || b.assignedDriverUid !== caller.uid || b.conditionReportOptIn !== true || claim?.path !== path) {
        throw new HttpsError('failed-precondition', 'Trip or consent changed during upload.');
      }
      tx.set(reportRef, { [input.phase]: { state: 'ready', path, atMs: now, note: input.note ?? '',
        odometerKm: input.phase === 'pickup' ? b.startOdometerKm ?? null : b.endOdometerKm ?? null }, updatedAtMs: serverTimestamp() }, { merge: true });
    });
  } catch (e) {
    await file.delete({ ignoreNotFound: true }).catch(() => undefined);
    await db().runTransaction(async (tx) => {
      const report = await tx.get(reportRef);
      if ((report.get(input.phase) as { path?: string } | undefined)?.path === path) {
        tx.set(reportRef, { [input.phase]: null }, { merge: true });
      }
    }).catch(() => undefined);
    throw e;
  }
  return { ok: true };
}
async function authorizedReport(caller: Caller, bookingId: string) {
  const [booking, report] = await Promise.all([db().doc('bookings/' + bookingId).get(), db().doc('tripConditionReports/' + bookingId).get()]);
  const b = booking.data() ?? {};
  if (!booking.exists || (!caller.claims.admin && !caller.claims.ops && b.customerUid !== caller.uid && b.assignedDriverUid !== caller.uid)) {
    throw new HttpsError('permission-denied', 'You cannot view this trip report.');
  }
  if (!report.exists || Number(report.get('expiresAtMs') ?? 0) <= Date.now()) return null;
  return { booking: b, report: report.data() ?? {} };
}
export async function getTripConditionForCaller(caller: Caller, raw: unknown) {
  const { bookingId } = parse(viewSchema, raw);
  const value = await authorizedReport(caller, bookingId);
  const entries = (['pickup', 'dropoff'] as const).flatMap((p) => {
    const item = value?.report[p] as Record<string, unknown> | undefined;
    return item?.state === 'ready' ? [{ phase: p, atMs: epochMs(item.atMs), note: String(item.note ?? ''), odometerKm: item.odometerKm ?? (p === 'pickup' ? value?.booking.startOdometerKm : value?.booking.endOdometerKm) ?? null }] : [];
  });
  const booking = value?.booking ?? (await db().doc('bookings/' + bookingId).get()).data() ?? {};
  return { optedIn: booking.conditionReportOptIn === true, entries };
}
export async function getTripConditionPhotoForCaller(caller: Caller, raw: unknown) {
  const input = parse(photoSchema, raw);
  const value = await authorizedReport(caller, input.bookingId);
  const item = value?.report[input.phase] as { state?: string; path?: string } | undefined;
  if (!item || item.state !== 'ready' || !item.path?.startsWith('trip-condition/' + input.bookingId + '/')) {
    throw new HttpsError('not-found', 'Condition photo not available.');
  }
  const file = bucket().file(item.path);
  const [[bytes], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
  return { dataUrl: 'data:' + String(metadata.contentType ?? 'image/jpeg') + ';base64,' + bytes.toString('base64') };
}
export async function deleteTripCondition(bookingId: string) {
  const [files] = await bucket().getFiles({ prefix: 'trip-condition/' + bookingId + '/' });
  for (let i = 0; i < files.length; i += 10) await Promise.all(files.slice(i, i + 10).map((file) => file.delete({ ignoreNotFound: true })));
  await db().doc('tripConditionReports/' + bookingId).delete();
}
export const sweepTripConditions = onSchedule({ region: REGION, schedule: 'every 24 hours', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 }, async () => {
  const rows = await db().collection('tripConditionReports').where('expiresAtMs', '<=', Date.now()).limit(100).get();
  for (const row of rows.docs) await deleteTripCondition(row.id);
});
export const submitTripCondition = onCall(CALLABLE_OPTIONS, (r) => submitTripConditionForCaller(requireVerifiedDriver(r), r.data));
export const getTripCondition = onCall(CALLABLE_OPTIONS, (r) => getTripConditionForCaller(requireAuth(r), r.data));
export const getTripConditionPhoto = onCall(CALLABLE_OPTIONS, (r) => getTripConditionPhotoForCaller(requireAuth(r), r.data));
