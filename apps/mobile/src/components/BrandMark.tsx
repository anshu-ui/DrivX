import { Image, View } from 'react-native';
import { useTheme } from '@drivx/ui';
import { appSurface } from '../lib/appSurface';

/**
 * The DrivX mark on its ink tile. `size` is the tile; the glyph inside is 68% of
 * it, which is the optical balance the app icon uses.
 */
export function BrandMark({
  size = 44,
  role = appSurface === 'driver' ? 'driver' : 'customer',
}: { size?: number; role?: 'customer' | 'driver' }) {
  const theme = useTheme();

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: theme.radius.lg,
        backgroundColor: role === 'driver' ? '#111827' : theme.colors.surfaceBrand,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      <Image
        source={role === 'driver'
          ? require('../../assets/driver-logo.png')
          : require('../../assets/customer-logo.png')}
        style={{ width: size, height: size }}
        resizeMode="cover"
        accessibilityLabel={role === 'driver' ? 'DrivX Driver' : 'DrivX Customer'}
      />
    </View>
  );
}
