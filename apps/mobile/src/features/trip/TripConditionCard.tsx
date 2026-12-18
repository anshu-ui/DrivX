import { useEffect, useState } from 'react';
import { Image, Platform, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import { dateTime } from '../customer/labels';
import { prepareUploadPhoto } from '../uploads/preparePhoto';

type Phase = 'pickup' | 'dropoff';
type Entry = { phase: Phase; atMs: number | null; note: string; odometerKm: number | null };
type Report = { optedIn: boolean; entries: Entry[] };

export function TripConditionCard({ bookingId, driver = false, status }: { bookingId: string; driver?: boolean; status: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [photo, setPhoto] = useState<{ phase: Phase; uri: string } | null>(null);
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void callFunction<{ bookingId: string }, Report>(firebase(), 'getTripCondition', { bookingId })
      .then((data) => { if (active) { setReport(data); setLoadError(null); } })
      .catch((e: unknown) => { if (active) setLoadError(e instanceof Error ? e.message : 'Could not load report.'); });
    return () => { active = false; };
  }, [open, bookingId, revision]);
  async function upload(phase: Phase, camera: boolean) {
    setBusy(true); setNotice(null);
    try {
      if (Platform.OS !== 'web') {
        const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) { setNotice(camera ? 'Allow camera access in settings to take a photo.' : 'Allow photo access in settings to choose a photo.'); return; }
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'], quality: 1, allowsEditing: false,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      };
      const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const asset = !result.canceled ? result.assets[0] : null;
      if (!asset) return;
      const prepared = await prepareUploadPhoto(asset.uri, { maxBytes: 2_000_000, maxDimension: 2000, base64: true });
      if (!prepared.base64) { setNotice('Could not prepare this photo. Please try again.'); return; }
      await callFunction(firebase(), 'submitTripCondition', { bookingId, phase, imageBase64: prepared.base64, note: note.trim() });
      setNote(''); setNotice('Condition photo saved.'); setRevision((v) => v + 1);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Photo upload failed.'); } finally { setBusy(false); }
  }
  async function showPhoto(phase: Phase) {
    setBusy(true); setNotice(null);
    try {
      if (photo?.phase === phase) { setPhoto(null); return; }
      const result = await callFunction<{ bookingId: string; phase: Phase }, { dataUrl: string }>(firebase(), 'getTripConditionPhoto', { bookingId, phase });
      setPhoto({ phase, uri: result.dataUrl });
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not load photo.'); } finally { setBusy(false); }
  }
  return <Card style={{ gap: theme.spacing.sm }}>
    <Button label={open ? 'Hide car condition report' : 'Car condition report'} appearance="secondary" fullWidth onPress={() => { setLoadError(null); setOpen(!open); }} />
    {open ? <>
      {loadError ? <View><Text variant="caption" accessibilityRole="alert">{loadError}</Text>
        <Button size="sm" appearance="secondary" label="Retry" onPress={() => { setLoadError(null); setRevision((v) => v + 1); }} /></View>
        : !report ? <Text variant="caption" tone="muted">Loading report…</Text> : !report.optedIn
        ? <Text variant="caption" tone="muted">The customer did not opt in to this report.</Text>
        : <>
          <Text variant="caption" tone="muted">Optional photos are visible to the trip participants and DrivX staff for up to 30 days.</Text>
          {report.entries.map((entry) => <View key={entry.phase} style={{ gap: 5 }}>
            <Text variant="bodyStrong">{entry.phase === 'pickup' ? 'Pickup' : 'Drop-off'} · {dateTime(entry.atMs)}</Text>
            {entry.odometerKm !== null ? <Text variant="caption" tone="muted">Odometer {entry.odometerKm} km</Text> : null}
            {entry.note ? <Text variant="caption">{entry.note}</Text> : null}
            <Button size="sm" appearance="secondary" disabled={busy} label={photo?.phase === entry.phase ? 'Hide photo' : 'View photo'} onPress={() => void showPhoto(entry.phase)} />
            {photo?.phase === entry.phase ? <Image source={{ uri: photo.uri }} resizeMode="contain" style={{ width: '100%', height: 190, borderRadius: 12 }} /> : null}
          </View>)}
          {driver ? (['pickup', 'dropoff'] as const).filter((phase) =>
            !report.entries.some((e) => e.phase === phase) &&
            (phase === 'pickup' ? ['driver_arrived', 'trip_started', 'in_progress'].includes(status) : ['trip_started', 'in_progress', 'destination_reached', 'completed'].includes(status))
          ).map((phase) => <View key={phase} style={{ gap: 7 }}>
            <Text variant="bodyStrong">Add {phase === 'pickup' ? 'pickup' : 'drop-off'} photo</Text>
            {phase === 'dropoff' && ['trip_started', 'in_progress'].includes(status) ? <Text variant="caption" tone="muted">Capture this after reaching the destination, before closing the trip.</Text> : null}
            <TextInput value={note} onChangeText={setNote} maxLength={300} placeholder="Optional condition note" placeholderTextColor={theme.colors.textFaint}
              style={{ minHeight: 46, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border, color: theme.colors.text }} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button size="sm" appearance="secondary" label="Camera" disabled={busy} onPress={() => void upload(phase, true)} />
              <Button size="sm" appearance="secondary" label="Gallery" disabled={busy} onPress={() => void upload(phase, false)} />
            </View>
          </View>) : null}
        </>}
      {notice ? <Text variant="caption" tone="muted" accessibilityRole="alert">{notice}</Text> : null}
    </> : null}
  </Card>;
}
