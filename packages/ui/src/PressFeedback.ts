import { Animated, Platform } from 'react-native';
import { useCallback, useRef } from 'react';

export function usePressFeedback(enabled = true, pressedScale = 0.985) {
  const scaleRef = useRef<Animated.Value | null>(null);
  if (!scaleRef.current) scaleRef.current = new Animated.Value(1);
  const scale = scaleRef.current;

  const pressIn = useCallback(() => {
    if (!enabled) return;
    Animated.spring(scale, {
      toValue: pressedScale,
      speed: 36,
      bounciness: 3,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [enabled, pressedScale, scale]);

  const pressOut = useCallback(() => {
    if (!enabled) return;
    Animated.spring(scale, {
      toValue: 1,
      speed: 32,
      bounciness: 3,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [enabled, scale]);

  return { scale, pressIn, pressOut };
}
