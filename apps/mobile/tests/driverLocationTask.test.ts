import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  let started = false;
  return {
    values,
    isStarted: () => started,
    setStarted: (value: boolean) => { started = value; },
    getItem: vi.fn(async (key: string) => values.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { values.delete(key); }),
    hasStarted: vi.fn(async () => started),
    start: vi.fn(async () => { started = true; }),
    stop: vi.fn(async () => { started = false; }),
  };
});

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: mocks.getItem, setItem: mocks.setItem, removeItem: mocks.removeItem },
}));
vi.mock('expo-location', () => ({
  Accuracy: { High: 4, Balanced: 3 },
  hasStartedLocationUpdatesAsync: mocks.hasStarted,
  startLocationUpdatesAsync: mocks.start,
  stopLocationUpdatesAsync: mocks.stop,
}));
vi.mock('expo-task-manager', () => ({ isTaskDefined: () => true, defineTask: vi.fn() }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('@drivx/firebase-client', () => ({ callFunction: vi.fn(), FunctionCallError: class extends Error {} }));
vi.mock('../src/lib/firebase', () => ({ firebase: vi.fn() }));

import { syncDriverLocationTask } from '../src/features/driver/locationTask';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.values.clear();
  mocks.setStarted(false);
  mocks.start.mockImplementation(async () => { mocks.setStarted(true); });
});

describe('driver location service transitions', () => {
  it('finishes an older start before stopping and starting the next trip', async () => {
    let finishStart!: () => void;
    const gate = new Promise<void>((resolve) => { finishStart = resolve; });
    mocks.start.mockImplementationOnce(async () => { await gate; mocks.setStarted(true); });
    const first = syncDriverLocationTask({ uid: 'driver', bookingId: 'first' });
    const stop = syncDriverLocationTask(null, 'driver');
    const second = syncDriverLocationTask({ uid: 'driver', bookingId: 'second' });
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1));
    expect(mocks.stop).not.toHaveBeenCalled();
    finishStart();
    await Promise.all([first, stop, second]);
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.isStarted()).toBe(true);
    expect(JSON.parse(mocks.values.get('drivx.driver.location.driver')!)).toMatchObject({ bookingId: 'second' });
  });

  it('allows a later retry after the OS rejects a start', async () => {
    mocks.start.mockRejectedValueOnce(new Error('service unavailable'));
    await expect(syncDriverLocationTask({ uid: 'driver', bookingId: 'first' })).rejects.toThrow('service unavailable');
    await expect(syncDriverLocationTask({ uid: 'driver', bookingId: 'first' })).resolves.toBeUndefined();
    expect(mocks.isStarted()).toBe(true);
  });
});
