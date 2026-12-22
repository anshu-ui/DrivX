const pickupTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

/** Show the customer's requested pickup in the service timezone. */
export function formatOfferPickupTime(scheduledForMs: number | null): string {
  if (scheduledForMs === null) return 'As soon as possible';
  const date = new Date(scheduledForMs);
  if (!Number.isFinite(date.getTime()) || scheduledForMs <= 0) return 'Pickup time unavailable';
  return `${pickupTimeFormatter.format(date)} IST`;
}
