import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Text, useTheme } from '@drivx/ui';
import type { GeoPointLite, Place } from '@drivx/domain';
import type { SavedPlaceView } from './queries';
import {
  devicePosition,
  useCurrentLocationPlace,
  usePlaceSearch,
  useResolvePlace,
} from './places';

/** How long a pause before the words in the box are worth a Google call. */
const DEBOUNCE_MS = 140;

type Row = { key: string; primary: string; secondary: string; onPress: () => void };

/**
 * The address picker inside the booking composer.
 *
 * Three sources in one list, in the order a customer actually uses them: the
 * position the phone already has, the places they saved, and typed search
 * against Google Places. Only the third costs money, so it is the last resort —
 * an empty box queries nothing, and a suggestion carries no coordinate until it
 * is tapped and resolved.
 */
export function PlaceSearchPanel({
  title,
  savedPlaces,
  pickedPlaceId,
  onPick,
  onOpenSavedPlaces,
}: {
  title: string;
  savedPlaces: SavedPlaceView[];
  /** The row that is already chosen, so the list shows a tick rather than guessing. */
  pickedPlaceId: string | null;
  onPick: (place: Place, name: string, placeKey: string) => void;
  onOpenSavedPlaces: () => void;
}) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [near, setNear] = useState<GeoPointLite | null>(null);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [showSearchInput, setShowSearchInput] = useState(true);
  const resolve = useResolvePlace();
  const currentLocation = useCurrentLocationPlace();
  const search = usePlaceSearch(debounced, near);
  const askedForFix = useRef(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Once Google has returned suggestions for the current text, close the
  // keyboard and let the choices take the top of the sheet. The query remains
  // available behind a small Change search action, so customers can refine it.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 3 || trimmed !== debounced || search.isFetching || search.isPending) return;
    const timer = setTimeout(() => {
      Keyboard.dismiss();
      setShowSearchInput(false);
    }, 800);
    return () => clearTimeout(timer);
  }, [debounced, query, search.isFetching, search.isPending, search.data]);

  // Asked once, not per render: the permission prompt must not reappear every
  // time the customer opens the sheet a second time.
  useEffect(() => {
    if (askedForFix.current) return;
    askedForFix.current = true;
    devicePosition()
      .then((position) => {
        setNear(position);
        if (!position) setLocationNote('Location is off, so search will not know where you are.');
      })
      .catch(() => setLocationNote('Could not read your position. Type an address instead.'));
  }, []);

  const busy = resolve.isPending || currentLocation.isPending;
  const outcome = search.data;

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];

    if (near) {
      list.push({
        key: 'current',
        primary: 'Use current location',
        secondary: locationNote ?? 'Near you',
        onPress: () => {
          currentLocation.mutate(near, {
            onSuccess: (result) => {
              if (result.failed) {
                setLocationNote(result.error.message);
                return;
              }
              onPick(result.place, result.place.label, 'current');
            },
          });
        },
      });
    }

    if (!debounced) {
      for (const saved of savedPlaces) {
        if (!saved.place) continue;
        list.push({
          key: saved.id,
          primary: saved.name,
          secondary: saved.place.label,
          onPress: () => onPick(saved.place!, saved.name, saved.id),
        });
      }
      return list;
    }

    for (const suggestion of outcome && !outcome.failed ? outcome.suggestions : []) {
      list.push({
        key: suggestion.placeId,
        primary: suggestion.mainText,
        secondary: suggestion.secondaryText,
        onPress: () => {
          resolve.mutate(suggestion.placeId, {
            onSuccess: (result) => {
              if (result.failed) {
                setSelectionError(result.error.message);
                return;
              }
              setSelectionError(null);
              onPick(result.place, result.place.label, suggestion.placeId);
            },
          });
        },
      });
    }
    return list;
  }, [currentLocation, debounced, locationNote, near, onPick, outcome, resolve, savedPlaces]);

  const statusLine = (() => {
    if (busy) return 'Finding that address…';
    if (search.isFetching) return 'Searching nearby places…';
    if (selectionError) return selectionError;
    if (search.isError) return 'Address search is temporarily unavailable. Please try again.';
    if (debounced.length > 0 && debounced.length < 2) return 'Type at least two characters.';
    if (outcome?.failed) return outcome.error.message;
    if (outcome && !outcome.configured) {
      return 'Address search is not configured on this build. Saved places still work.';
    }
    if (debounced && rows.filter((row) => row.key !== 'current').length === 0 && !search.isPending) {
      return `No match for “${debounced}”. Try a landmark or a PIN code.`;
    }
    return null;
  })();

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm }}>
        <Text variant="label" tone="muted">{title}</Text>
        {!showSearchInput && query.trim() ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Change address search"
            onPress={() => {
              setShowSearchInput(true);
              setTimeout(() => inputRef.current?.focus(), 40);
            }}
            style={({ pressed }) => ({
              minHeight: 44,
              justifyContent: 'center',
              paddingHorizontal: theme.spacing.xs,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text variant="label" tone="brand">Edit search</Text>
          </Pressable>
        ) : null}
      </View>

      {showSearchInput ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.spacing.xs,
            borderRadius: theme.radius.md,
            borderWidth: theme.borderWidth.thin,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface,
            paddingHorizontal: theme.spacing.sm,
          }}
        >
          <Ionicons name="search-outline" size={16} color={theme.colors.textMuted} />
          <TextInput
            ref={inputRef}
            value={query}
            onFocus={() => setShowSearchInput(true)}
            onChangeText={(value) => { setSelectionError(null); setQuery(value); }}
            accessibilityLabel="Search for an address"
            placeholder="Search pickup or drop location"
            returnKeyType="search"
            onSubmitEditing={() => { Keyboard.dismiss(); setShowSearchInput(false); }}
            autoCorrect={false}
            style={{
              flex: 1,
              paddingVertical: theme.spacing.sm,
              color: theme.colors.text,
              fontFamily: theme.fontFamily.text,
              fontSize: theme.typography.body.fontSize,
            }}
          />
          {query ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear address search"
              onPress={() => { setQuery(''); setShowSearchInput(true); }}
              hitSlop={8}
              style={{ minWidth: 40, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close-circle" size={16} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : query.trim() ? (
        <Text variant="caption" tone="muted" numberOfLines={1}>
          Results for “{query.trim()}”
        </Text>
      ) : null}

      {rows.map((row) => {
        const isSelected = pickedPlaceId === row.key;
        return (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            disabled={busy}
            onPress={row.onPress}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.spacing.sm,
              paddingVertical: theme.spacing.sm,
              paddingHorizontal: theme.spacing.sm,
              borderRadius: theme.radius.sm,
              backgroundColor: isSelected
                ? theme.colors.primary
                : pressed
                  ? theme.colors.surfaceMuted
                  : 'transparent',
              opacity: busy ? 0.55 : 1,
            })}
          >
            <Ionicons
              name={row.key === 'current' ? 'locate-outline' : 'location-outline'}
              size={16}
              color={isSelected ? theme.colors.onPrimary : theme.colors.textBrand}
            />
            <View style={{ flex: 1 }}>
              <Text variant="body" numberOfLines={1} style={isSelected ? { color: theme.colors.onPrimary } : undefined}>
                {row.primary}
              </Text>
              {row.secondary ? (
                <Text variant="caption" tone="muted" numberOfLines={1} style={isSelected ? { color: theme.colors.onPrimary } : undefined}>
                  {row.secondary}
                </Text>
              ) : null}
            </View>
            {isSelected ? (
              <Ionicons name="checkmark-circle" size={18} color={theme.colors.onPrimary} />
            ) : null}
          </Pressable>
        );
      })}

      {statusLine ? (
        <Text variant="caption" tone={outcome?.failed || selectionError ? 'warning' : 'muted'}>
          {statusLine}
        </Text>
      ) : null}

      {!query.trim() ? (
        <Button
          label="Manage saved places"
          onPress={onOpenSavedPlaces}
          appearance="ghost"
          size="sm"
        />
      ) : null}
    </View>
  );
}
