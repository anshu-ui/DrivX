import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AndroidImportance,
  addNotificationResponseReceivedListener,
  clearLastNotificationResponseAsync,
  getLastNotificationResponseAsync,
  getPermissionsAsync,
  requestPermissionsAsync,
  scheduleNotificationAsync,
  setNotificationChannelAsync,
  setNotificationHandler,
} from 'expo-notifications';
import { router, type Href } from 'expo-router';
import { Platform } from 'react-native';
import type { User } from 'firebase/auth';
import { deleteToken, getMessaging, getToken, onMessage, onTokenRefresh, registerDeviceForRemoteMessages } from '@react-native-firebase/messaging';
import { getMessaging as getWebMessaging, getToken as getWebToken, isSupported as isWebMessagingSupported, onMessage as onWebMessage, deleteToken as deleteWebToken } from 'firebase/messaging';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import type { AppSurface } from '../../lib/appSurface';
import { trackAppHealthEvent } from '../../lib/analytics';
import { matchesPushRecipient, presentPushUnlessInboxShows } from './notificationPresentation';
import { notificationRouteForSurface } from '../notificationRoutes';

type NotificationSurface = Exclude<AppSurface, null>;
const ANDROID_TRIP_CHANNEL_ID = 'drivx_trip_alerts';
const preferenceKey = (uid: string, surface: NotificationSurface) => `drivx.push.enabled.${surface}.${uid}`;
const legacyPreferenceKey = (uid: string) => `drivx.push.enabled.${uid}`;
let lastOpenedNotificationId: string | null = null;
const detachingPush = new Set<string>();

/** Move existing opt-ins to the new per-app setting without prompting again. */
export async function pushPreferenceEnabled(uid: string, surface: NotificationSurface): Promise<boolean> {
  if (await AsyncStorage.getItem(preferenceKey(uid, surface)) === 'true') return true;
  if (await AsyncStorage.getItem(legacyPreferenceKey(uid)) !== 'true') return false;
  await AsyncStorage.setItem(preferenceKey(uid, surface), 'true');
  return true;
}

function openNotificationRoute(
  response: NonNullable<Awaited<ReturnType<typeof getLastNotificationResponseAsync>>>,
  uid: string,
  surface: NotificationSurface,
) {
  const request = response.notification.request;
  if (!matchesPushRecipient(request.content.data, uid, surface)) return;
  const requestId = request.identifier;
  if (requestId && requestId === lastOpenedNotificationId) return;
  lastOpenedNotificationId = requestId || null;
  const route = notificationRouteForSurface(request.content.data?.route, surface);
  if (route) router.push(route as Href);
  void clearLastNotificationResponseAsync().catch(() => undefined);
}

setNotificationHandler({
  handleNotification: async (notification) => {
    // Foreground FCM messages are presented by onMessage or the live inbox.
    // iOS may also ask Expo to present the same remote notification.
    const trigger = notification.request.trigger;
    const remote = Boolean(trigger && 'type' in trigger && trigger.type === 'push');
    return {
      shouldShowBanner: !remote,
      shouldShowList: !remote,
      shouldPlaySound: !remote,
      shouldSetBadge: !remote,
    };
  },
});

async function registerToken(user: User, token: string, surface: NotificationSurface) {
  if (detachingPush.has(user.uid) || firebase().auth.currentUser?.uid !== user.uid) return;
  await callFunction(firebase(), 'registerDeviceToken', {
    token,
    platform: Platform.OS === 'web' ? 'web' : Platform.OS === 'ios' ? 'ios' : 'android',
    surface,
  });
}

/** Best effort while the old session can still authorize its token removal. */
export async function detachPushForSignOut(user: User, surface: NotificationSurface): Promise<void> {
  detachingPush.add(user.uid);
  if (Platform.OS === 'web') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const detach = async () => {
      if (!await pushPreferenceEnabled(user.uid, surface)) return;
      const messaging = getMessaging();
      const token = await getToken(messaging);
      if (firebase().auth.currentUser?.uid !== user.uid) return;
      try {
        await callFunction(firebase(), 'unregisterDeviceToken', { token, surface });
      } finally {
        if (firebase().auth.currentUser?.uid === user.uid) await deleteToken(messaging).catch(() => undefined);
      }
    };
    await Promise.race([detach(), new Promise<void>((resolve) => { timer = setTimeout(resolve, 5000); })]);
  } catch {
    // Sign-out must still succeed if push services are unavailable.
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function webMessagingAndToken(requestPermission: boolean, appRole: NotificationSurface): Promise<{ messaging: ReturnType<typeof getWebMessaging>; token: string }> {
  if (!('Notification' in globalThis)) throw new Error('This browser does not support notifications.');
  if (!('serviceWorker' in navigator)) throw new Error('This browser cannot register the DrivX notification worker.');

  // Start the permission prompt synchronously from the user's tap. Awaiting
  // Firebase's async support probe first can consume browser user activation,
  // causing browsers to suppress the prompt and leaving Go Online gated off.
  let permission = Notification.permission;
  const permissionRequest = permission !== 'granted' && requestPermission
    ? Notification.requestPermission()
    : Promise.resolve(permission);
  const [messagingSupported, resolvedPermission] = await Promise.all([
    isWebMessagingSupported(),
    permissionRequest,
  ]);
  permission = resolvedPermission;
  if (!messagingSupported) throw new Error('This browser does not support Firebase push notifications. Try Chrome, or add DrivX to your Home Screen in Safari on iPhone.');
  if (permission !== 'granted') throw new Error('Allow notifications in your browser settings, then try again.');
  const vapidKey = process.env.EXPO_PUBLIC_FIREBASE_VAPID_KEY
    || (window as Window & { DRIVX_FIREBASE_CONFIG?: { vapidKey?: string } }).DRIVX_FIREBASE_CONFIG?.vapidKey;
  if (!vapidKey) throw new Error('Web push is not configured yet. Add the Firebase Web Push public key and reload DrivX.');
  const workerPath = `/${appRole}/firebase-messaging-sw.js`;
  const registration = await navigator.serviceWorker.register(workerPath);
  await navigator.serviceWorker.ready;
  const messaging = getWebMessaging(firebase().app);
  const token = await getWebToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (token.length < 20) throw new Error('Firebase did not return a valid browser push token.');
  return { messaging, token };
}

async function currentDeviceToken(requestPermission: boolean, surface: NotificationSurface): Promise<string> {
  if (Platform.OS === 'web') {
    return (await webMessagingAndToken(requestPermission, surface)).token;
  }
  if (Platform.OS === 'android') {
    await setNotificationChannelAsync(ANDROID_TRIP_CHANNEL_ID, {
      name: 'DrivX trip alerts',
      description: 'Booking offers, driver arrival and trip status updates.',
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 250, 200, 250],
      lightColor: '#2563EB',
      enableLights: true,
      enableVibrate: true,
      sound: 'default',
    });
  }
  let permission = await getPermissionsAsync();
  if (!permission.granted && requestPermission) permission = await requestPermissionsAsync();
  if (!permission.granted) throw new Error('Notification permission is off. Enable it in Android Settings to receive trip alerts.');
  const messaging = getMessaging();
  if (Platform.OS === 'ios' && !messaging.isDeviceRegisteredForRemoteMessages) {
    await registerDeviceForRemoteMessages(messaging);
  }
  const token = await getToken(messaging);
  if (token.length < 20) throw new Error('Firebase did not return a valid push token.');
  return token;
}

/** Called only from the user's explicit Enable action in Account. */
export async function enablePushNotifications(user: User, surface: NotificationSurface): Promise<void> {
  try {
    const token = await currentDeviceToken(true, surface);
    await registerToken(user, token, surface);
    await AsyncStorage.setItem(preferenceKey(user.uid, surface), 'true');
    trackAppHealthEvent('push_registration', 'success');
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.dispatchEvent(new Event('drivx:push-preference-changed'));
  } catch (error) {
    trackAppHealthEvent('push_registration', 'failure', error);
    throw error;
  }
}

export async function disablePushNotifications(user: User, surface: NotificationSurface): Promise<void> {
  const token = Platform.OS === 'web'
    ? await currentDeviceToken(false, surface)
    : await currentDeviceToken(false, surface).catch(() => '');
  if (token) await callFunction(firebase(), 'unregisterDeviceToken', { token, surface });
  await AsyncStorage.removeItem(preferenceKey(user.uid, surface));
  await AsyncStorage.removeItem(legacyPreferenceKey(user.uid));
  if (Platform.OS !== 'web') await deleteToken(getMessaging());
  else if (token) await deleteWebToken(getWebMessaging(firebase().app));
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.dispatchEvent(new Event('drivx:push-preference-changed'));
}

/** Re-register an opted-in device when the app opens or its FCM token rotates. */
export function usePushRegistrationSync(user: User | null, surface: NotificationSurface) {
  useEffect(() => {
    if (!user) return undefined;
    detachingPush.delete(user.uid);
    let active = true;
    if (Platform.OS === 'web') {
      let stopMessage: (() => void) | undefined;
      const syncWebPush = async () => {
        stopMessage?.();
        stopMessage = undefined;
        const enabled = await pushPreferenceEnabled(user.uid, surface);
        if (!active || !enabled || !('Notification' in globalThis) || Notification.permission !== 'granted') return;
        const { messaging, token } = await webMessagingAndToken(false, surface);
        if (!active) return;
        await registerToken(user, token, surface);
        trackAppHealthEvent('push_registration', 'success');
        stopMessage = onWebMessage(messaging, (message) => {
          if (!active || Notification.permission !== 'granted' || !matchesPushRecipient(message.data, user.uid, surface)) return;
          presentPushUnlessInboxShows(message.data?.notificationId, () => {
            if (!active || Notification.permission !== 'granted') return;
            const title = message.notification?.title ?? 'DrivX update';
            const body = message.notification?.body ?? 'There is an update to your booking.';
            try {
              const notification = new Notification(title, { body, icon: '/favicon.ico', data: message.data });
              notification.onclick = () => {
                const route = notificationRouteForSurface(message.data?.route, surface) ?? '/';
                const base = `/${surface}`;
                const targetPath = route === '/' ? `${base}/` : route.startsWith(`${base}/`) ? route : `${base}${route.startsWith('/') ? route : `/${route}`}`;
                window.location.assign(new URL(targetPath, window.location.origin).href);
              };
            } catch { /* Inbox remains available. */ }
          });
        });
      };
      const onSyncFailure = (error: unknown) => {
        if (active) trackAppHealthEvent('push_registration', 'failure', error);
      };
      const onPreferenceChanged = () => void syncWebPush().catch(onSyncFailure);
      void syncWebPush().catch(onSyncFailure);
      window.addEventListener('drivx:push-preference-changed', onPreferenceChanged);
      return () => {
        active = false;
        window.removeEventListener('drivx:push-preference-changed', onPreferenceChanged);
        stopMessage?.();
      };
    }
    const sync = async (token?: string) => {
      if (!await pushPreferenceEnabled(user.uid, surface)) return;
      const resolved = token ?? await currentDeviceToken(false, surface);
      if (active) {
        await registerToken(user, resolved, surface);
        trackAppHealthEvent('push_registration', 'success');
      }
    };
    const onSyncFailure = (error: unknown) => {
      if (active) trackAppHealthEvent('push_registration', 'failure', error);
    };
    void sync().catch(onSyncFailure);
    const messaging = getMessaging();
    const stopToken = onTokenRefresh(messaging, (token) => void sync(token).catch(onSyncFailure));
    const stopMessage = onMessage(messaging, (message) => {
      if (!matchesPushRecipient(message.data, user.uid, surface)) return;
      const notificationId = message.data?.notificationId;
      presentPushUnlessInboxShows(typeof notificationId === 'string' ? notificationId : undefined, () => {
        if (!active) return;
        const title = message.notification?.title ?? 'DrivX update';
        const body = message.notification?.body ?? 'There is an update to your booking.';
        void scheduleNotificationAsync({
          content: {
            title,
            body,
            data: message.data,
            sound: 'default',
            color: '#2563EB',
            priority: 'high',
          },
          trigger: Platform.OS === 'android' ? { channelId: ANDROID_TRIP_CHANNEL_ID } : null,
        }).catch(() => undefined);
      });
    });
    const openResponse = (response: NonNullable<Awaited<ReturnType<typeof getLastNotificationResponseAsync>>>) =>
      openNotificationRoute(response, user.uid, surface);
    const stopResponse = addNotificationResponseReceivedListener(openResponse);
    void getLastNotificationResponseAsync().then((response) => {
      if (response) openResponse(response);
    }).catch(() => undefined);
    return () => {
      active = false;
      stopToken();
      stopMessage();
      stopResponse.remove();
    };
  }, [user, surface]);
}
