import { getApp as getNativeApp } from '@react-native-firebase/app';
import {
  getAuth as getNativeAuth,
  verifyPhoneNumber,
} from '@react-native-firebase/auth';
import { PhoneAuthProvider, signInWithCredential } from 'firebase/auth';
import type { FirebaseClients, NativePhoneVerifier, PhoneSession } from '@drivx/firebase-client';

/**
 * Native app verification sends the SMS. We use verifyPhoneNumber instead of
 * signInWithPhoneNumber because the latter can auto-sign-in on Android before
 * the user enters a code. DrivX's Firestore and callable clients use the Web
 * Auth instance, so the native verification ID/code must be exchanged there.
 */
export function createNativePhoneVerifier(clients: FirebaseClients): NativePhoneVerifier {
  return {
    async start(e164, forceResend = false) {
      const listener = verifyPhoneNumber(
        getNativeAuth(getNativeApp()),
        e164,
        forceResend,
      );

      let resolveAutoCode!: (code: string | null) => void;
      let autoCodeSettled = false;
      let autoCodeTimeout: ReturnType<typeof setTimeout> | undefined;
      const autoRetrievedCode = new Promise<string | null>((resolve) => {
        resolveAutoCode = resolve;
      });
      const finishAutoCode = (code: string | null) => {
        if (autoCodeSettled) return;
        autoCodeSettled = true;
        if (autoCodeTimeout) clearTimeout(autoCodeTimeout);
        resolveAutoCode(code);
      };
      autoCodeTimeout = setTimeout(() => finishAutoCode(null), 65_000);

      let resolveSession!: (session: PhoneSession) => void;
      let rejectSession!: (error: unknown) => void;
      let sessionSettled = false;
      let requestTimeout: ReturnType<typeof setTimeout> | undefined;
      const session = new Promise<PhoneSession>((resolve, reject) => {
        resolveSession = resolve;
        rejectSession = reject;
      });
      const finishSession = (verificationId: string) => {
        if (sessionSettled) return;
        if (!verificationId) {
          sessionSettled = true;
          finishAutoCode(null);
          rejectSession(new Error('Firebase did not return an SMS verification ID. Request a new code.'));
          return;
        }
        sessionSettled = true;
        if (requestTimeout) clearTimeout(requestTimeout);
        resolveSession({
          verificationId,
          autoRetrievedCode,
          confirm: async (code) => {
            finishAutoCode(null);
            const credential = PhoneAuthProvider.credential(verificationId, code);
            return (await signInWithCredential(clients.auth, credential)).user;
          },
        });
      };
      requestTimeout = setTimeout(() => {
        if (sessionSettled) return;
        sessionSettled = true;
        finishAutoCode(null);
        rejectSession(new Error('Firebase did not confirm that the SMS was sent. Check your connection and request a fresh code.'));
      }, 30_000);

      listener.on(
        'state_changed',
        (snapshot) => {
          if (snapshot.state === 'sent') finishSession(snapshot.verificationId);
          if (snapshot.state === 'verified') {
            finishSession(snapshot.verificationId);
            finishAutoCode(snapshot.code);
          }
          if (snapshot.state === 'timeout') {
            finishSession(snapshot.verificationId);
            finishAutoCode(null);
          }
        },
        (error) => {
          finishAutoCode(null);
          if (!sessionSettled) {
            sessionSettled = true;
            if (requestTimeout) clearTimeout(requestTimeout);
            rejectSession(error);
          }
        },
      );

      return session;
    },
  };
}
