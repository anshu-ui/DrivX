import Constants from 'expo-constants';
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppleMaps, GoogleMaps } from 'expo-maps';
import { Linking, Platform, View } from 'react-native';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import type { Place } from '@drivx/domain';
import type { LiveDriverFix } from './liveLocation';
import { trackAppHealthEvent } from '../../lib/analytics';

function coordinates(place: Place | null | undefined) {
  return place ? { latitude: place.location.lat, longitude: place.location.lng } : null;
}

export function TripMapPanel({
  pickup,
  destination,
  stops = [],
  driverFix,
  customerFix,
  routePolyline,
  routeMode = 'trip',
  driverTitle = 'Your driver',
  title = 'Trip map',
  height = 230,
  compact = false,
}: {
  pickup: Place | null | undefined;
  destination: Place | null | undefined;
  stops?: Place[];
  driverFix?: LiveDriverFix | null;
  customerFix?: LiveDriverFix | null;
  routePolyline?: string | null;
  /** Focus the current driver-to-pickup route before the trip begins. */
  routeMode?: 'pickup' | 'trip';
  driverTitle?: string;
  title?: string;
  height?: number;
  /** Immersive, map-first variant used by the customer booking screen. */
  compact?: boolean;
}) {
  const theme = useTheme();
  const nativeMapReportedRef = useRef(false);
  const [androidMapState, setAndroidMapState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [mapAttempt, setMapAttempt] = useState(0);
  const pickupPoint = coordinates(pickup);
  const destinationPoint = coordinates(destination);
  const stopPoints = stops.map(coordinates).filter((point) => point !== null);
  const driverPoint = driverFix ? { latitude: driverFix.lat, longitude: driverFix.lng } : null;
  const customerPoint = customerFix ? { latitude: customerFix.lat, longitude: customerFix.lng } : null;
  const routeCoordinates = useMemo(() => decodePolyline(routePolyline), [routePolyline]);
  const polylines = routeCoordinates.length > 1
    ? [{ id: 'trip-route', coordinates: routeCoordinates, color: theme.colors.primary, width: 6 }]
    : [];
  // While the driver is travelling to pickup, frame that road route. Including
  // the trip destination here zoomed the customer out to the entire journey and
  // made the live driver-to-pickup preview unreadable.
  const routeBounds = routeMode === 'pickup'
    ? [...routeCoordinates, pickupPoint, ...(routeCoordinates.length > 1 ? [] : [driverPoint])].filter((point) => point !== null)
    : [pickupPoint, ...stopPoints, destinationPoint, ...routeCoordinates].filter((point) => point !== null);
  const points = routeBounds.length > 1
    ? routeBounds
    : routeMode === 'pickup'
      ? [pickupPoint, driverPoint].filter((point) => point !== null)
      : [pickupPoint, destinationPoint].filter((point) => point !== null);

  // The first booking frame still shows a usable city map before the customer
  // chooses an address. This is only the launch-area camera centre; no pin or
  // current-location claim is rendered until we have a real coordinate.
  const latitudes = points.map((point) => point.latitude);
  const longitudes = points.map((point) => point.longitude);
  const latitudeSpread = latitudes.length ? Math.max(...latitudes) - Math.min(...latitudes) : 0;
  const longitudeSpread = longitudes.length ? Math.max(...longitudes) - Math.min(...longitudes) : 0;
  const centre = points.length
    ? { latitude: (Math.max(...latitudes) + Math.min(...latitudes)) / 2, longitude: (Math.max(...longitudes) + Math.min(...longitudes)) / 2 }
    : { latitude: 28.4595, longitude: 77.0266 };
  const spread = Math.max(latitudeSpread, longitudeSpread);
  const zoom = spread < 0.012 ? 15 : spread < 0.04 ? 13 : spread < 0.12 ? 11 : spread < 0.5 ? 8 : 6;
  const extra = Constants.expoConfig?.extra as { mapsAndroidConfigured?: boolean } | undefined;
  const reportNativeMapOutcome = useCallback((outcome: 'success' | 'failure', error?: string) => {
    if (nativeMapReportedRef.current) return;
    nativeMapReportedRef.current = true;
    trackAppHealthEvent('map_load', outcome, error);
  }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    if (Platform.OS === 'android' && !extra?.mapsAndroidConfigured) {
      reportNativeMapOutcome('failure', 'map_key_missing');
      return undefined;
    }
    if (Platform.OS === 'android' && androidMapState !== 'loading') return undefined;
    const timeout = setTimeout(() => {
      reportNativeMapOutcome('failure', 'map_load_timeout');
      if (Platform.OS === 'android') setAndroidMapState('failed');
    }, 20_000);
    return () => clearTimeout(timeout);
  }, [androidMapState, extra?.mapsAndroidConfigured, mapAttempt, reportNativeMapOutcome]);

  const retryMap = () => {
    nativeMapReportedRef.current = false;
    setAndroidMapState('loading');
    setMapAttempt((attempt) => attempt + 1);
  };

  const waypointQuery = stopPoints.length ? '&waypoints=' + encodeURIComponent(stopPoints.map((p) => p.latitude + ',' + p.longitude).join('|')) : '';
  const webMapUrl = pickupPoint && destinationPoint
    ? `https://maps.google.com/maps?saddr=${pickupPoint.latitude},${pickupPoint.longitude}&daddr=${destinationPoint.latitude},${destinationPoint.longitude}${waypointQuery}&output=embed`
    : `https://maps.google.com/maps?q=${centre.latitude},${centre.longitude}&z=${zoom}&output=embed`;

  return (
    <Card style={{ gap: compact ? 0 : theme.spacing.sm, padding: 0, overflow: 'hidden' }}>
      {!compact ? <View style={{ paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.md, gap: theme.spacing.xxs }}>
        <Text variant="subheading" tone="brand">{title}</Text>
        <Text variant="caption" tone="muted">
          {driverFix
            ? driverFix.stale
              ? 'Last driver location is old; waiting for a fresh update.'
              : 'Driver location updates live while this booking is active.'
            : 'Pickup and destination on the map. Driver position appears after they share a live fix.'}
        </Text>
      </View> : null}
      {Platform.OS === 'android' && (!extra?.mapsAndroidConfigured || androidMapState === 'failed') ? (
        <MapUnavailable
          height={height}
          pickup={pickup}
          destination={routeMode === 'trip' ? destination : null}
          onRetry={extra?.mapsAndroidConfigured ? retryMap : undefined}
        />
      ) : Platform.OS === 'ios' ? (
        <AppleMaps.View
          style={{ height, width: '100%' }}
          colorScheme={AppleMaps.MapColorScheme.LIGHT}
          cameraPosition={{ coordinates: centre, zoom }}
          markers={[
            ...(pickupPoint ? [{ id: 'pickup', coordinates: pickupPoint, title: 'Pickup', tintColor: theme.colors.primary }] : []),
            ...(routeMode === 'trip' ? stopPoints.map((point, i) => ({ id: 'stop-' + i, coordinates: point, title: 'Stop ' + (i + 1), tintColor: theme.colors.primary })) : []),
            ...(routeMode === 'trip' && destinationPoint ? [{ id: 'destination', coordinates: destinationPoint, title: 'Destination', tintColor: theme.colors.primaryInk }] : []),
            ...(driverPoint ? [{ id: 'driver', coordinates: driverPoint, title: driverFix?.stale ? `${driverTitle} · last update is stale` : driverTitle, tintColor: theme.colors.primaryInk, systemImage: 'car.fill' }] : []),
            ...(customerPoint ? [{ id: 'customer', coordinates: customerPoint, title: customerFix?.stale ? 'Customer · last update is stale' : 'Customer', tintColor: theme.colors.primaryInk, systemImage: 'figure.walk' }] : []),
          ]}
          polylines={polylines}
          onCameraMove={() => reportNativeMapOutcome('success')}
          uiSettings={{ compassEnabled: true, scaleBarEnabled: true }}
        />
      ) : Platform.OS === 'android' ? (
        <GoogleMaps.View
          key={mapAttempt}
          style={{ height, width: '100%' }}
          cameraPosition={{ coordinates: centre, zoom }}
          markers={[
            ...(pickupPoint ? [{ id: 'pickup', coordinates: pickupPoint, title: 'Pickup', snippet: pickup?.label ?? '' }] : []),
            ...(routeMode === 'trip' ? stopPoints.map((point, i) => ({ id: 'stop-' + i, coordinates: point, title: 'Stop ' + (i + 1), snippet: stops[i]?.label ?? '' })) : []),
            ...(routeMode === 'trip' && destinationPoint ? [{ id: 'destination', coordinates: destinationPoint, title: 'Destination', snippet: destination?.label ?? '' }] : []),
            ...(driverPoint ? [{ id: 'driver', coordinates: driverPoint, title: driverFix?.stale ? `${driverTitle} · last update is stale` : driverTitle, snippet: 'Live booking location' }] : []),
            ...(customerPoint ? [{ id: 'customer', coordinates: customerPoint, title: customerFix?.stale ? 'Customer · last update is stale' : 'Customer', snippet: 'Live customer location' }] : []),
          ]}
          polylines={polylines}
          onMapLoaded={() => {
            setAndroidMapState('loaded');
            reportNativeMapOutcome('success');
          }}
          properties={{
            isMyLocationEnabled: false,
            mapStyleOptions: {
              json: JSON.stringify([
              { elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
              { elementType: 'labels.text.fill', stylers: [{ color: '#686662' }] },
              { elementType: 'labels.text.stroke', stylers: [{ color: '#FFFFFF' }] },
              { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#DFDDD8' }] },
              { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
              { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#E8EFE6' }] },
              { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
              { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#F4E7D4' }] },
              { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#DFDDD8' }] },
              { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#E9E3D9' }] },
              { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#E8F0F5' }] },
              ]),
            },
          }}
          colorScheme={GoogleMaps.MapColorScheme.LIGHT}
          uiSettings={{ compassEnabled: true, myLocationButtonEnabled: false, zoomControlsEnabled: true }}
        />
      ) : (
        <View style={{ height, width: '100%', overflow: 'hidden', backgroundColor: theme.colors.surfaceMuted }}>
          {createElement('iframe', {
            title: title,
            src: webMapUrl,
            loading: 'lazy',
            allowFullScreen: true,
            referrerPolicy: 'no-referrer-when-downgrade',
            style: { width: '100%', height: '100%', border: 0 },
          })}
        </View>
      )}
    </Card>
  );
}

function MapUnavailable({
  height, pickup, destination, onRetry,
}: {
  height: number;
  pickup: Place | null | undefined;
  destination: Place | null | undefined;
  onRetry?: () => void;
}) {
  const theme = useTheme();
  const [openFailed, setOpenFailed] = useState(false);
  const start = coordinates(pickup);
  const end = coordinates(destination);
  const target = end ?? start;
  const point = (p: { latitude: number; longitude: number }) => encodeURIComponent(`${p.latitude},${p.longitude}`);
  const url = start && end
    ? `https://www.google.com/maps/dir/?api=1&origin=${point(start)}&destination=${point(end)}&travelmode=driving`
    : target ? `https://www.google.com/maps/search/?api=1&query=${point(target)}` : null;
  return (
    <View style={{ minHeight: height, backgroundColor: theme.colors.surfaceMuted, padding: theme.spacing.md, justifyContent: 'center', gap: theme.spacing.xs }}>
      <Text variant="label" tone="brand">Map unavailable</Text>
      <Text variant="caption" tone="muted">Check your internet connection. Trip addresses are still available below.</Text>
      {pickup ? <Text variant="caption">Pickup · {pickup.label}</Text> : null}
      {destination ? <Text variant="caption">Destination · {destination.label}</Text> : null}
      {onRetry ? <Button label="Retry map" appearance="secondary" size="sm" onPress={onRetry} /> : null}
      {url ? <Button label="Open in Google Maps" appearance="secondary" size="sm" onPress={() => {
        setOpenFailed(false);
        void Linking.openURL(url).catch(() => setOpenFailed(true));
      }} /> : null}
      {openFailed ? <Text variant="caption" tone="muted">Could not open Google Maps. Please try again.</Text> : null}
    </View>
  );
}

/** Google's encoded polyline format, decoded to native map coordinates. */
function decodePolyline(encoded: string | null | undefined): { latitude: number; longitude: number }[] {
  if (!encoded || encoded.length > 100_000) return [];
  const points: { latitude: number; longitude: number }[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const delta = () => {
    let result = 0;
    let shift = 0;
    while (index < encoded.length && shift < 35) {
      const byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) throw new Error('Invalid encoded route');
      result |= (byte & 0x1f) << shift;
      if (byte < 0x20) return result & 1 ? ~(result >> 1) : result >> 1;
      shift += 5;
    }
    throw new Error('Truncated encoded route');
  };
  try {
    while (index < encoded.length) {
      lat += delta();
      lng += delta();

      const latitude = lat / 1e5;
      const longitude = lng / 1e5;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
      points.push({ latitude, longitude });
    }
  } catch {
    return [];
  }
  return points;
}
