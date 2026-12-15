const base = require('./app.json').expo;
const fs = require('node:fs');
const path = require('node:path');

const variants = {
  combined: { name: 'DrivX', suffix: 'app', scheme: 'drivx', surface: null, icon: './assets/icon.png' },
  customer: { name: 'DrivX Customer', suffix: 'customer', scheme: 'drivxcustomer', surface: 'customer', icon: './assets/customer-logo.png', iconBackground: '#2563EB' },
  driver: { name: 'DrivX Driver', suffix: 'driver', scheme: 'drivxdriver', surface: 'driver', icon: './assets/driver-logo.png', iconBackground: '#111827' },
  admin: { name: 'DrivX Admin', suffix: 'admin', scheme: 'drivxadmin', surface: 'admin', icon: './assets/icon.png' },
};

module.exports = ({ config }) => {
  // Expo evaluates this file again when Gradle bundles the JavaScript. Android
  // Studio does not inherit the shell variable used by `expo prebuild`, so
  // remember the selected variant beside the app config for that later pass.
  // This is what keeps the embedded Expo config (and route surface) aligned
  // with the native package id during Android Studio builds.
  const variantFile = path.join(__dirname, '.drivx-app-variant');
  const requestedVariant = process.env.DRIVX_APP_VARIANT;
  if (requestedVariant) {
    if (!variants[requestedVariant]) throw new Error(`Unknown DRIVX_APP_VARIANT: ${requestedVariant}`);
    fs.writeFileSync(variantFile, `${requestedVariant}\n`);
  }
  const key = requestedVariant || (fs.existsSync(variantFile) ? fs.readFileSync(variantFile, 'utf8').trim() : 'combined');
  const variant = variants[key];
  if (!variant) throw new Error(`Unknown DRIVX_APP_VARIANT: ${key}`);
  const bundle = `in.drivx.${variant.suffix}`;
  const iosInfoPlist = {
    ...base.ios?.infoPlist,
    ...config.ios?.infoPlist,
  };
  if (variant.surface !== 'driver') {
    delete iosInfoPlist.NSLocationAlwaysAndWhenInUseUsageDescription;
    delete iosInfoPlist.NSLocationAlwaysUsageDescription;
    delete iosInfoPlist.NSCameraUsageDescription;
    delete iosInfoPlist.NSPhotoLibraryUsageDescription;
    delete iosInfoPlist.NSMicrophoneUsageDescription;
  }
  const plugins = [
    ...new Set([
      ...(base.plugins ?? []),
      ...(config.plugins ?? []),
      './plugins/withFirebaseAnalyticsWithoutAdIdSupport',
      'expo-system-ui',
      ['expo-image-picker', {
        cameraPermission: variant.surface === 'driver'
          ? 'DrivX uses the camera when a Driver taps “Take a photo” to capture a profile photo or a required verification document, such as the front or back of a driving licence, Aadhaar card or PAN card. The selected image is uploaded to the Driver’s DrivX account for review by DrivX operations.'
          : false,
        photosPermission: variant.surface === 'driver'
          ? 'DrivX opens the photo library when a Driver taps “From gallery” to select a profile photo or a required verification document, such as a driving licence, Aadhaar card or PAN card. The selected image is uploaded to the Driver’s DrivX account for review by DrivX operations.'
          : false,
        microphonePermission: false,
      }],
      '@react-native-firebase/app',
      '@react-native-firebase/auth',
      '@react-native-firebase/analytics',
      '@react-native-firebase/messaging',
      ['expo-maps', { requestLocationPermission: true, locationPermission: 'DrivX uses your location to show pickup and active trip routes.' }],
      ...(variant.surface === 'driver' ? [[ 'expo-location', {
        locationWhenInUsePermission: 'DrivX uses your location to find nearby trips and show your live route while driving.',
        locationAlwaysAndWhenInUsePermission: 'DrivX shares your live location with your customer while an assigned booking is active, even when the app is in the background. Sharing stops when the booking ends.',
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
        isIosBackgroundLocationEnabled: true,
      }]] : []),
      './plugins/withFirebaseMessagingOverrides',
      ['expo-notifications', {
        defaultChannel: 'drivx_trip_alerts',
        color: '#2563EB',
        icon: './assets/android-icon-monochrome.png',
        enableBackgroundRemoteNotifications: true,
      }],
      ['expo-build-properties', { android: { kotlinVersion: '2.4.0' } }],
    ]),
  ];
  // `experiments.baseUrl` is for web apps exported under a hosting subpath.
  // Keep it out of native builds: iOS and Android route from `/`, while web
  // exports may opt into `/driver`, `/customer`, or `/admin` explicitly.
  const webBaseUrl = process.env.DRIVX_WEB_BASE_URL === 'true'
    ? ({ driver: '/driver', customer: '/customer', admin: '/admin' }[variant.surface] ?? undefined)
    : undefined;
  return {
    ...base,
    ...config,
    icon: variant.icon,
    splash: {
      ...base.splash,
      ...config.splash,
      ...(variant.surface === 'customer' || variant.surface === 'driver'
        ? { image: variant.icon }
        : {}),
    },
    name: variant.name,
    slug: 'drivx',
    scheme: variant.scheme,
    ios: {
      ...base.ios,
      ...config.ios,
      bundleIdentifier: bundle,
      googleServicesFile: `./firebase/ios/${key}/GoogleService-Info.plist`,
      infoPlist: {
        ...iosInfoPlist,
        // DrivX uses analytics for fixed screen names, not ad attribution.
        // Also disable Firebase's optional on-device Google Ads conversion data.
        GOOGLE_ADS_ON_DEVICE_CONVERSION_EVENT_DATA_ENABLED: false,
      },
    },
    android: {
      ...base.android,
      ...config.android,
      package: bundle,
      googleServicesFile: './firebase/google-services.json',
      config: {
        ...base.android?.config,
        ...config.android?.config,
        googleMaps: {
          ...base.android?.config?.googleMaps,
          ...config.android?.config?.googleMaps,
          apiKey: process.env.GOOGLE_MAPS_ANDROID_API_KEY || undefined,
        },
      },
      adaptiveIcon: {
        ...base.android?.adaptiveIcon,
        ...config.android?.adaptiveIcon,
        ...(variant.surface === 'customer' || variant.surface === 'driver'
          ? { foregroundImage: variant.icon, backgroundColor: variant.iconBackground }
          : {}),
      },
    },
    plugins,
    experiments: {
      ...base.experiments,
      ...config.experiments,
      ...(webBaseUrl ? { baseUrl: webBaseUrl } : {}),
    },
    extra: {
      ...base.extra,
      ...config.extra,
      appSurface: variant.surface,
      mapsAndroidConfigured: Boolean(process.env.GOOGLE_MAPS_ANDROID_API_KEY),
    },
  };
};
