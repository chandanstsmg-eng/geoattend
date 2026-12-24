import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * iamin365 employee app configuration.
 *
 * Environment (read at build / bundle time):
 *   EXPO_PUBLIC_API_URL          API base URL, e.g. http://192.168.1.20:4400 (dev) or https://api.example.com (prod)
 *   GOOGLE_MAPS_ANDROID_API_KEY  Google Maps SDK for Android key (map screen falls back to a text panel without it)
 *   APP_VARIANT                  development | preview | production (set by eas.json profiles)
 *   ALLOW_CLEARTEXT              "1" to allow plain-HTTP API traffic in a non-development build (LAN testing only)
 *   EAS_PROJECT_ID               EAS project id (enables Expo push tokens); `eas init` can also write it here
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = process.env.APP_VARIANT ?? 'development';
  const isProduction = variant === 'production';
  // Cleartext HTTP is only for talking to the API on the developer's LAN. Production must use HTTPS.
  const allowCleartext = !isProduction && (variant === 'development' || process.env.ALLOW_CLEARTEXT === '1');
  const googleMapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() || '';
  const projectId = process.env.EAS_PROJECT_ID?.trim() || undefined;
  // A store build without a secure server address would fail for every employee, so it must not build at all.
  if (isProduction && !/^https:\/\/\S+$/.test(process.env.EXPO_PUBLIC_API_URL?.trim() ?? '')) {
    throw new Error('EXPO_PUBLIC_API_URL must be an https:// address for a production build.');
  }

  return {
    ...config,
    name: variant === 'production' ? 'iamin365' : variant === 'preview' ? 'iamin365 (Preview)' : 'iamin365 (Dev)',
    slug: 'timesync',
    scheme: 'timesync',
    version: '1.2.0', // 1.1.0: redesigned interface (same API and behaviour); 1.2.0: renamed to iamin365, temporary logo
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    platforms: ['android', 'ios'],
    ios: {
      supportsTablet: false,
      bundleIdentifier: isProduction ? 'com.dhishaai.timesync' : `com.dhishaai.timesync.${variant}`,
      infoPlist: {
        UIBackgroundModes: ['location'],
        NSLocationWhenInUseUsageDescription:
          'iamin365 uses your location during a shift you start to check whether you are inside your workplace area so you can mark attendance.',
        NSLocationAlwaysAndWhenInUseUsageDescription:
          'iamin365 shares your location with your employer only while a shift you started is open, including when the app is in the background. Tracking stops when the shift ends.',
        NSCameraUsageDescription: 'iamin365 uses the camera only when you tap "Capture Attendance Photo" to take your attendance photo.',
        ...(allowCleartext ? { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true } } : {}),
      },
    },
    android: {
      package: isProduction ? 'com.dhishaai.timesync' : `com.dhishaai.timesync.${variant}`,
      // Must go up with every release that replaces an installed copy (1.0.0 was 1, 1.1.0 was 2).
      versionCode: 3,
      // Saved locations and photos must not leave the phone through Android's cloud backup.
      allowBackup: false,
      adaptiveIcon: {
        backgroundColor: '#083E5A',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      permissions: [
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.ACCESS_BACKGROUND_LOCATION',
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.CAMERA',
      ],
      // No microphone, no gallery/storage access. SYSTEM_ALERT_WINDOW is only kept for the dev client overlay.
      blockedPermissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        ...(variant === 'development' ? [] : ['android.permission.SYSTEM_ALERT_WINDOW']),
      ],
      config: googleMapsKey ? { googleMaps: { apiKey: googleMapsKey } } : undefined,
      predictiveBackGestureEnabled: false,
    },
    plugins: [
      'expo-router',
      'expo-secure-store',
      [
        'expo-splash-screen',
        { image: './assets/splash-icon.png', imageWidth: 160, resizeMode: 'contain', backgroundColor: '#083E5A' },
      ],
      'expo-status-bar',
      // The brand typeface (the wordmark's own font, SIL OFL 1.1), embedded at build time so text never flashes in a
      // fallback font. On Android the family name is the file name: PlusJakartaSans_700Bold and so on (lib/theme.ts).
      [
        'expo-font',
        {
          fonts: [
            './assets/fonts/PlusJakartaSans_400Regular.ttf',
            './assets/fonts/PlusJakartaSans_500Medium.ttf',
            './assets/fonts/PlusJakartaSans_600SemiBold.ttf',
            './assets/fonts/PlusJakartaSans_700Bold.ttf',
            './assets/fonts/PlusJakartaSans_800ExtraBold.ttf',
          ],
        },
      ],
      [
        'expo-location',
        {
          isAndroidBackgroundLocationEnabled: true,
          isAndroidForegroundServiceEnabled: true,
          isIosBackgroundLocationEnabled: true,
          locationWhenInUsePermission:
            'iamin365 uses your location during a shift you start to check whether you are inside your workplace area so you can mark attendance.',
          locationAlwaysAndWhenInUsePermission:
            'iamin365 shares your location with your employer only while a shift you started is open, including when the app is in the background. Tracking stops when the shift ends.',
          locationAlwaysPermission:
            'iamin365 shares your location with your employer only while a shift you started is open. Tracking stops when the shift ends.',
          motionUsagePermission: false,
        },
      ],
      [
        'expo-camera',
        {
          cameraPermission: 'iamin365 uses the camera only when you tap "Capture Attendance Photo" to take your attendance photo.',
          microphonePermission: false,
          recordAudioAndroid: false,
          barcodeScannerEnabled: false,
        },
      ],
      ['expo-notifications', { color: '#E36C00' }],
      // Keep the Maps meta-data consistent with android.config.googleMaps (this plugin removes it when no key is given).
      ['react-native-maps', googleMapsKey ? { androidGoogleMapsApiKey: googleMapsKey } : {}],
      [
        'expo-build-properties',
        {
          android: {
            usesCleartextTraffic: allowCleartext,
            // Release builds are shrunk by R8. WorkManager (used by expo-task-manager and expo-notifications) builds its
            // Room database by class name at start-up; once R8 renamed it the app crashed on launch (seen 22 Nov 2026,
            // Android 14 emulator: "Failed to create an instance of class androidx.work.impl.WorkDatabase").
            extraProguardRules: ['-keep class * extends androidx.room.RoomDatabase { *; }', '-keep class androidx.work.impl.WorkDatabase_Impl { *; }'].join('\n'),
          },
        },
      ],
    ],
    experiments: { typedRoutes: false },
    extra: {
      appVariant: variant,
      googleMapsConfigured: googleMapsKey.length > 0,
      allowCleartext,
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
};
