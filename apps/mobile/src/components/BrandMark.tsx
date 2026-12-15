import { Image, Platform, View } from 'react-native';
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
  const website = Platform.OS === 'web';

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: theme.radius.lg,
        backgroundColor: website ? '#FFFFFF' : role === 'driver' ? '#111827' : theme.colors.surfaceBrand,
        borderWidth: website ? 1 : 0,
        borderColor: website ? '#E1E5EF' : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      <Image
        source={website
          ? require('../../assets/drivx-web-mark.png')
          : role === 'driver'
            ? require('../../assets/driver-logo.png')
            : require('../../assets/customer-logo.png')}
        style={{ width: website ? size * 0.78 : size, height: website ? size * 0.78 : size }}
        resizeMode={website ? 'contain' : 'cover'}
        accessibilityLabel={role === 'driver' ? 'DrivX Driver' : 'DrivX Customer'}
      />
    </View>
  );
}
