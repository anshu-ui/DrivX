import { afterEach, describe, expect, it, vi } from 'vitest';
import { markInboxAlertShown, matchesPushRecipient, presentPushUnlessInboxShows } from '../src/features/customer/notificationPresentation';

afterEach(() => vi.useRealTimers());

describe('notification presentation', () => {
  it('rejects a notification for another account or app', () => {
    expect(matchesPushRecipient({ recipientUid: 'one', surface: 'customer' }, 'one', 'driver')).toBe(false);
    expect(matchesPushRecipient({ recipientUid: 'two', surface: 'driver' }, 'one', 'driver')).toBe(false);
    expect(matchesPushRecipient({ recipientUid: 'one', surface: 'all' }, 'one', 'driver')).toBe(true);
    expect(matchesPushRecipient(undefined, 'one', 'driver')).toBe(true);
  });

  it('presents an inbox and a push for the same id only once', () => {
    vi.useFakeTimers();
    const present = vi.fn();
    presentPushUnlessInboxShows('inbox-first', present);
    expect(markInboxAlertShown('inbox-first')).toBe(true);
    vi.advanceTimersByTime(1500);
    expect(present).not.toHaveBeenCalled();

    presentPushUnlessInboxShows('push-first', present);
    presentPushUnlessInboxShows('push-first', present);
    vi.advanceTimersByTime(1500);
    expect(present).toHaveBeenCalledTimes(1);
    expect(markInboxAlertShown('push-first')).toBe(false);
  });
});
