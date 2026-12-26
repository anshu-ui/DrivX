import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useForm, useWatch } from 'react-hook-form';
import { indiaPhoneSchema } from '@drivx/domain';
import { Button, Card, Field, Screen, Text, useTheme } from '@drivx/ui';
import { useSession } from '../features/auth/AuthProvider';
import { type PhoneSession } from '@drivx/firebase-client';
import { firebase, drivxAuth } from '../lib/firebase';
import { BrandMark } from '../components/BrandMark';
import { appSurface, isCombinedApp } from '../lib/appSurface';
import { trackAppHealthEvent } from '../lib/analytics';

type PhoneForm = { phone: string };

const OTP_RESEND_DELAY_SECONDS = 30;

function phoneAuthErrorMessage(error: unknown): string {
  const value = error as { code?: unknown; message?: unknown } | null;
  const code = typeof value?.code === 'string' ? value.code.toLowerCase() : '';
  const message = typeof value?.message === 'string' ? value.message : String(error ?? '');
  const details = `${code} ${message}`.toLowerCase();

  if (code === 'auth/too-many-requests') {
    return 'Firebase has temporarily limited OTP requests. Wait a minute before trying again; repeated requests can extend the limit.';
  }
  if (details.includes('error code:39') || details.includes('error code: 39')) {
    return 'The OTP service returned a temporary error (39). Wait a minute, then request one fresh code. If it keeps happening, contact DrivX support; it is not caused by the code you entered.';
  }
  if (
    ['auth/code-expired', 'auth/session-expired', 'auth/invalid-verification-id'].includes(code) ||
    details.includes('session-expired') ||
    details.includes('code-expired')
  ) {
    return 'This OTP has expired. Tap “Resend code” for a fresh OTP, then enter the newest message.';
  }
  if (
    ['auth/invalid-verification-code', 'auth/invalid-credential'].includes(code) ||
    details.includes('invalid verification code')
  ) {
    return 'That code does not match the latest OTP. Check the newest SMS or resend a fresh code.';
  }

  return message || 'Firebase could not complete phone sign-in. Request a fresh code and try again.';
}

function shouldApplyOtpCooldown(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown } | null;
  const code = typeof value?.code === 'string' ? value.code.toLowerCase() : '';
  const message = typeof value?.message === 'string' ? value.message.toLowerCase() : '';
  return code === 'auth/too-many-requests' || message.includes('error code:39') || message.includes('error code: 39');
}

function isExpiredOtpSession(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown } | null;
  const code = typeof value?.code === 'string' ? value.code.toLowerCase() : '';
  const message = typeof value?.message === 'string' ? value.message.toLowerCase() : '';
  return ['auth/code-expired', 'auth/session-expired', 'auth/invalid-verification-id'].includes(code) ||
    message.includes('session-expired') || message.includes('code-expired');
}

export default function SignIn() {
  const theme = useTheme();
  const { status } = useSession();
  const [step, setStep] = useState<'phone' | 'otp' | 'verifying'>('phone');
  const [session, setSession] = useState<PhoneSession | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otpWaitSeconds, setOtpWaitSeconds] = useState(0);
  const busyRef = useRef(false);
  const activeSessionRef = useRef<PhoneSession | null>(null);

  useEffect(() => {
    if (otpWaitSeconds <= 0) return undefined;
    const timer = setTimeout(() => setOtpWaitSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [otpWaitSeconds]);

  const { control, setValue } = useForm<PhoneForm>({ defaultValues: { phone: '' } });
  const phone = useWatch({ control, name: 'phone' });

  const emulatorMode = firebase().env.useEmulators;
  const combinedApp = isCombinedApp;
  const driverApp = appSurface === 'driver';
  const customerApp = appSurface === 'customer';

  // A verified code leaves the session signed in, and the route guard at `/`
  // picks the surface for that role. Staying on this form would also let the
  // same verification id be submitted twice, which Auth refuses.
  if (status === 'signed_in') return <Redirect href="/" />;

  const requestOtp = async (e164: string, forceResend = false) => {
    if (busyRef.current || otpWaitSeconds > 0) return;
    busyRef.current = true;
    activeSessionRef.current = null;
    setCode('');
    setError(null);
    setBusy(true);
    try {
      // A resend must replace the previous verification ID. Native Android
      // also receives Firebase's force-resend hint so the newest SMS is the
      // only code this screen accepts.
      const started = await drivxAuth().sendOtp(e164, undefined, { forceResend });
      trackAppHealthEvent('otp_send', 'success');
      activeSessionRef.current = started;
      setSession(started);
      setStep('otp');
      setOtpWaitSeconds(OTP_RESEND_DELAY_SECONDS);
      void started.autoRetrievedCode?.then((autoCode) => {
        if (autoCode && activeSessionRef.current === started) {
          setCode((current) => current.length === 6 ? current : autoCode);
        }
      });
    } catch (err) {
      trackAppHealthEvent('otp_send', 'failure', err);
      activeSessionRef.current = null;
      if (forceResend) {
        setSession(null);
        setStep('phone');
      }
      const message = phoneAuthErrorMessage(err);
      if (shouldApplyOtpCooldown(err)) setOtpWaitSeconds(60);
      const code = (err as { code?: string } | null)?.code;
      const isLocalWeb = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
      if (!emulatorMode && code === 'auth/invalid-app-credential' && isLocalWeb) {
        setError('Real SMS OTP cannot be requested from this localhost preview. Open the deployed DrivX site on an authorized Firebase domain to test live OTP.');
      } else {
        setError(
          emulatorMode
            ? `${message}\n\nStart the local backend with \`npm run emulators\` and try again.`
            : message,
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const onSubmitPhone = async () => {
    const parsed = indiaPhoneSchema.safeParse(phone);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the mobile number.');
      return;
    }
    if (otpWaitSeconds > 0) return;
    await requestOtp(parsed.data);
  };

  const onResendCode = async () => {
    const parsed = indiaPhoneSchema.safeParse(phone);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the mobile number.');
      return;
    }
    await requestOtp(parsed.data, true);
  };

  const onSubmitCode = async () => {
    if (!session || code.trim().length !== 6 || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await session.confirm(code.trim());
      trackAppHealthEvent('otp_verify', 'success');
      // AuthProvider adopts the Firebase session from onAuthStateChanged.
      // Calling refresh here used to repeat token, claims, and profile reads.
      activeSessionRef.current = null;
      setStep('verifying');
    } catch (err) {
      trackAppHealthEvent('otp_verify', 'failure', err);
      const message = phoneAuthErrorMessage(err);
      if (isExpiredOtpSession(err)) {
        // Do not leave an expired verification ID active; the next attempt
        // starts a fresh Firebase session instead of resubmitting a dead code.
        setCode('');
        activeSessionRef.current = null;
        setSession(null);
        setStep('phone');
        setOtpWaitSeconds(0);
      }
      if (shouldApplyOtpCooldown(err)) setOtpWaitSeconds(60);
      setError(message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ gap: theme.spacing.xl, paddingTop: theme.spacing.xxxl }}>
        <View style={{ gap: theme.spacing.xs }}>
          <View style={{ marginBottom: theme.spacing.sm }}>
            <BrandMark size={56} />
          </View>
          <Text variant="wordmark" tone="brand">
            DRIVX
          </Text>
          <Text variant="caption" tone="muted">{driverApp ? 'DRIVER APP' : customerApp ? 'CUSTOMER APP' : 'DRIVX'}</Text>
          <Text variant="display" tone="brand">
            {driverApp ? 'Drive with DrivX.' : customerApp ? 'Your journey. Your way.' : 'Your journey. Your way.'}
          </Text>
          <Text variant="caption" tone="muted">
            {driverApp
              ? 'Manage duty, review trip offers and see your earnings clearly.'
              : 'Book a verified driver to get behind the wheel of your own car.'}
          </Text>
        </View>

        <Card style={{ gap: theme.spacing.lg }}>
          {step === 'verifying' ? (
            <Text variant="body" tone="muted" accessibilityRole="text">
              Code verified. Finishing sign-in…
            </Text>
          ) : step === 'phone' || !session ? (
            <>
              <Field
                label="Mobile number"
                keyboardType="phone-pad"
                autoComplete="tel-country-code"
                textContentType="telephoneNumber"
                maxLength={14}
                value={phone}
                onChangeText={(value) => setValue('phone', value, { shouldValidate: false })}
                helper="We send a one-time code by SMS. India numbers only for now."
                accessibilityLabel="Indian mobile number"
              />
              <Button
                label={otpWaitSeconds > 0 ? `Try again in ${otpWaitSeconds}s` : 'Send code'}
                onPress={onSubmitPhone}
                loading={busy}
                disabled={otpWaitSeconds > 0}
                fullWidth
              />
            </>
          ) : (
            <>
              <Text variant="body" tone="muted">
                Enter the 6-digit code sent to {phone}.
              </Text>
              <Field
                label="One-time code"
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                maxLength={6}
                value={code}
                onChangeText={setCode}
                helper="The code expires in a few minutes."
                accessibilityLabel="SMS one-time code"
              />
              {session.emulatorSmsCode ? (
                <View
                  style={{
                    gap: theme.spacing.xs,
                    borderRadius: theme.radius.md,
                    borderWidth: theme.borderWidth.thin,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surfaceMuted,
                    padding: theme.spacing.md,
                  }}
                >
                  <Text variant="caption" tone="faint">
                    Emulator mode · no SMS is sent. The Auth emulator generated code{' '}
                    <Text variant="caption">{session.emulatorSmsCode}</Text> for {phone}, and that is
                    the code it checks. A development build with @react-native-firebase/auth delivers
                    it by SMS instead.
                  </Text>
                  <Button
                    label="Fill emulator code"
                    onPress={() => setCode(session.emulatorSmsCode ?? '')}
                    appearance="secondary"
                    size="sm"
                  />
                </View>
              ) : null}
              <Button
                label="Verify and continue"
                onPress={onSubmitCode}
                loading={busy}
                disabled={code.trim().length !== 6}
                fullWidth
              />
              <Button
                label={otpWaitSeconds > 0 ? `Resend code in ${otpWaitSeconds}s` : 'Resend code'}
                onPress={onResendCode}
                loading={busy}
                disabled={otpWaitSeconds > 0}
                appearance="secondary"
                size="sm"
              />
              <Button
                label="Change number"
                onPress={() => {
                  setStep('phone');
                  activeSessionRef.current = null;
                  setSession(null);
                  setCode('');
                }}
                appearance="ghost"
                size="sm"
              />
            </>
          )}

          {error ? (
            <Text variant="caption" tone="danger" accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
        </Card>

        <View style={{ gap: theme.spacing.sm }}>
          {emulatorMode && combinedApp ? (
            <Button
              label="Developer sign-in (emulator only)"
              onPress={() => router.push('/dev-sign-in')}
              appearance="secondary"
              size="sm"
              fullWidth
            />
          ) : null}
        </View>
      </View>
    </Screen>
  );
}
