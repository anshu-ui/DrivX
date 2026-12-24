import { RTDB_RETENTION } from '@drivx/domain';
import { rtdb } from './admin';

/** Keep active trip authorization and its realtime record alive with valid fixes. */
export async function refreshTripTracking(input: {
  bookingId: string;
  driverUid: string;
  customerUid: string | null;
  status: string;
  routeGeometryRef: string | null;
  nowMs?: number;
}) {
  const nowMs = input.nowMs ?? Date.now();
  const activeRef = rtdb().ref(`activeBookings/${input.bookingId}`);
  const authzRef = rtdb().ref(`authz/${input.bookingId}`);

  await Promise.all([
    authzRef.transaction((current) => ({
      ...(current ?? {}),
      bookingId: input.bookingId,
      driverUid: input.driverUid,
      customerUid: input.customerUid,
      trackingEnabled: true,
      sharedWith: {
        ...(current?.sharedWith ?? {}),
        [input.driverUid]: true,
        ...(input.customerUid ? { [input.customerUid]: true } : {}),
      },
      startedAtMs: Number.isFinite(Number(current?.startedAtMs))
        ? Number(current.startedAtMs)
        : nowMs,
    })),
    activeRef.update({
      bookingId: input.bookingId,
      driverUid: input.driverUid,
      customerUid: input.customerUid,
      status: input.status,
      routeGeometryRef: input.routeGeometryRef,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + RTDB_RETENTION.activeBookingTtlMs,
    }),
  ]);

}
