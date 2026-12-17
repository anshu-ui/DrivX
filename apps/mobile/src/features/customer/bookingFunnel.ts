import { Platform } from 'react-native';
import { callFunction, FunctionCallError } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';

type Stage = 'opened' | 'fare_shown' | 'submitted' | 'confirmed' | 'submit_failed';

/** Analytics must never prevent a customer from booking. No trip addresses or contact data are sent. */
export function trackBookingFunnel(sessionId: string, stage: Stage, serviceTypeId?: string, bookingId?: string, error?: unknown) {
  const platform = Platform.OS === 'android' || Platform.OS === 'ios' || Platform.OS === 'web' ? Platform.OS : 'other';
  const failureCode = error instanceof FunctionCallError && error.code !== 'unimplemented' ? error.code : 'unknown';
  void callFunction(firebase(), 'trackBookingFunnel', {
    sessionId, stage, platform, serviceTypeId, bookingId, ...(stage === 'submit_failed' ? { failureCode } : {}),
  }).catch(() => {
    // Telemetry is best effort, including while offline or before the gateway is deployed.
  });
}
