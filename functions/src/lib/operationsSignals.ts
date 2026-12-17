type Data = Record<string, unknown>;

const number = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const object = (v: unknown): Data => v && typeof v === 'object' ? v as Data : {};

/** Review hints only. These thresholds never change a fare or a driver's standing. */
export function fareReviewHints(booking: Data, arrival: Data = {}) {
  const hints: string[] = [];
  const actual = number(booking.actualDistanceMeters);
  const estimated = number(booking.estimatedDistanceMeters);
  const seconds = number(booking.actualDurationSeconds);
  const final = number(object(booking.finalFare).totalPaise);
  const quote = number(object(booking.estimate).totalPaise);
  if (actual !== null && estimated !== null && estimated >= 1000 && actual >= estimated * 2 && actual - estimated >= 5000) {
    hints.push('Distance substantially exceeds the estimate');
  }
  if (actual !== null && seconds !== null && seconds >= 60 && actual / seconds * 3.6 > 130) {
    hints.push('Average recorded speed exceeds 130 km/h');
  }
  if (final !== null && quote !== null && quote > 0 && final >= quote * 1.5 && final - quote >= 20000) {
    hints.push('Final fare substantially exceeds the estimate');
  }
  const accuracy = number(arrival.accuracyMeters);
  if (accuracy !== null && accuracy > 100) hints.push('Arrival GPS accuracy was low');
  return hints;
}

export function feedbackCategory(comment: unknown, score: unknown) {
  const text = typeof comment === 'string' ? comment.toLowerCase() : '';
  if (/unsafe|accident|harass|threat|injur|emergency|darr|khatar|accident|suraksha/.test(text)) return 'safety';
  if (/fare|charge|expensive|refund|payment|gst|paise|paisa|zyada/.test(text)) return 'fare_payment';
  if (/late|delay|wait|arriv|deri|deer/.test(text)) return 'pickup_delay';
  if (/rude|behavio|polite|driver|badtam|badmash/.test(text) && (Number(score) <= 3 || /rude|badtam|badmash/.test(text))) return 'driver_conduct';
  if (/app|crash|map|otp|login/.test(text)) return 'app_issue';
  return 'general_feedback';
}

export function pickupDelayMinutes(scheduledMs: number | null, etaCalculatedMs: number | null, etaMinutes: number | null, now: number): number | null {
  if (scheduledMs === null) return null;
  const freshEta = etaCalculatedMs !== null && etaMinutes !== null && etaMinutes >= 0 &&
    etaCalculatedMs <= now && now - etaCalculatedMs <= 10 * 60_000;
  const predicted = freshEta ? Math.max(now, etaCalculatedMs + etaMinutes * 60_000) : now;
  return Math.max(0, Math.ceil((predicted - scheduledMs) / 60_000));
}
