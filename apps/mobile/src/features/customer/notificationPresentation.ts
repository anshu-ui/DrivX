// Give the live inbox a moment to present a foreground update. If it cannot
// connect, the push handler still presents the notification locally.
const shown = new Map<string, number>();

/** Reserve one foreground presentation per notification, across inbox and push. */
export function markInboxAlertShown(id: string): boolean {
  const now = Date.now();
  for (const [key, time] of shown) {
    if (now - time > 60_000) shown.delete(key);
  }
  if (shown.has(id)) return false;
  shown.set(id, now);
  return true;
}

export function matchesPushRecipient(data: Record<string, unknown> | undefined, uid: string, surface: string): boolean {
  if (!data) return true;
  if (typeof data.recipientUid === 'string' && data.recipientUid !== uid) return false;
  return typeof data.surface !== 'string' || data.surface === 'all' || data.surface === surface;
}

export function presentPushUnlessInboxShows(id: string | undefined, present: () => void) {
  if (!id) {
    present();
    return;
  }
  setTimeout(() => {
    if (markInboxAlertShown(id)) present();
  }, 1500);
}
