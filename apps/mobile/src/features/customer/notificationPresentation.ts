// Give the live inbox a moment to present a foreground update. If it cannot
// connect, the push handler still presents the notification locally.
const shown = new Map<string, number>();

export function markInboxAlertShown(id: string) {
  const now = Date.now();
  for (const [key, time] of shown) {
    if (now - time > 60_000) shown.delete(key);
  }
  shown.set(id, now);
}

export function presentPushUnlessInboxShows(id: string | undefined, present: () => void) {
  if (!id) {
    present();
    return;
  }
  setTimeout(() => {
    if (!shown.has(id)) present();
  }, 1500);
}
