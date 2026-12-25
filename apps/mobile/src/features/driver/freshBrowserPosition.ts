/** Request an uncached browser GPS sample for actions that require a fresh fix. */
export function getFreshBrowserPosition(
  geolocation: Pick<Geolocation, 'getCurrentPosition'>,
): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(
      resolve,
      (error) => {
        const message = error.code === 1
          ? 'Location permission allow karein, phir Duty chalu karein.'
          : error.code === 3
            ? 'Fresh GPS fix nahi mil raha. Location on karke thoda wait karein, phir try karein.'
            : 'GPS fix nahi mil raha. Location on karke dobara try karein.';
        reject(new Error(message));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    );
  });
}
