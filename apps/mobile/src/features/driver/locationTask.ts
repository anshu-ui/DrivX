import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Accuracy,
  hasStartedLocationUpdatesAsync,
  startLocationUpdatesAsync,
  stopLocationUpdatesAsync,
  type LocationObject,
} from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';
import { callFunction, FunctionCallError } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import { safeHeadingDegrees, safeSpeedMps } from '../../lib/locationTelemetry';

export const DRIVER_LOCATION_TASK = 'drivx-driver-live-location';
const LOCATION_TASK_REVISION = 3;
const preferenceKey = (uid: string) => `drivx.driver.location.${uid}`;

type LocationState = { uid: string; bookingId: string };
let pendingSync: Promise<void> = Promise.resolve();

if (!TaskManager.isTaskDefined(DRIVER_LOCATION_TASK)) {
  TaskManager.defineTask(DRIVER_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data) return;
    // The foreground watcher already publishes while the app is active.
    // Keep this task registered for background updates without sending twice.
    if (AppState.currentState === 'active') return;
    const locations = (data as { locations?: LocationObject[] }).locations;
    const fix = locations?.at(-1);
    if (!fix) return;
    if (fix.coords.accuracy !== null && fix.coords.accuracy > 100) return;

    try {
      const user = firebase().auth.currentUser;
      if (!user) return;
      const saved = await AsyncStorage.getItem(preferenceKey(user.uid));
      if (!saved) return;
      const state = JSON.parse(saved) as LocationState;
      if (state.uid !== user.uid) return;
      if (!state.bookingId) {
        await syncDriverLocationTask(null, user.uid);
        return;
      }
      await callFunction(firebase(), 'publishDriverLocation', {
        bookingId: state.bookingId,
        lat: fix.coords.latitude,
        lng: fix.coords.longitude,
        accuracyMeters: fix.coords.accuracy ?? 100,
        headingDegrees: safeHeadingDegrees(fix.coords.heading),
        speedMps: safeSpeedMps(fix.coords.speed),
        fixTimeMs: Math.trunc(fix.timestamp),
      });
    } catch (reason) {
      if (
        reason instanceof FunctionCallError &&
        (reason.code === 'not-found' || reason.code === 'permission-denied' ||
          reason.code === 'failed-precondition' && reason.message.includes('only available while this trip is active'))
      ) {
        await syncDriverLocationTask(null, firebase().auth.currentUser?.uid);
        return;
      }
      // A transient network or auth race must not stop the OS location service.
      // The next GPS fix retries; the customer UI calls stale positions out.
    }
  });
}

/** Keep OS-level background location alive only while a booking is assigned. */
export async function syncDriverLocationTask(state: LocationState | null, uidToClear?: string | null): Promise<void> {
  if (Platform.OS === 'web') return;
  // Sign-out and a trip transition can both request a change while the OS is
  // still starting its service. Apply changes in order so an older stop cannot
  // cancel a newer start.
  const next = pendingSync.then(() => applyDriverLocationTask(state, uidToClear));
  pendingSync = next.catch(() => undefined);
  return next;
}

async function applyDriverLocationTask(state: LocationState | null, uidToClear?: string | null): Promise<void> {
  const registered = await hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  if (!state?.bookingId) {
    if (registered) await stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
    const uid = state?.uid ?? uidToClear;
    if (uid) await AsyncStorage.removeItem(preferenceKey(uid));
    return;
  }

  const saved = JSON.stringify({ ...state, revision: LOCATION_TASK_REVISION });
  const previous = await AsyncStorage.getItem(preferenceKey(state.uid));
  await AsyncStorage.setItem(preferenceKey(state.uid), saved);
  // Keep the foreground service running across ordinary app closure. Restart
  // only when duty/trip mode changes, so an assignment does not leave a GPS gap.
  if (registered && previous === saved) return;
  if (registered) await stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  await startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {
    accuracy: state.bookingId ? Accuracy.High : Accuracy.Balanced,
    timeInterval: state.bookingId ? 5_000 : 15_000,
    distanceInterval: state.bookingId ? 0 : 20,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: 'DrivX driver location is active',
      notificationBody: 'Sharing your live position for this assigned booking. Location sharing stops when the booking ends.',
      notificationColor: '#2563EB',
      killServiceOnDestroy: false,
    },
  });
}
