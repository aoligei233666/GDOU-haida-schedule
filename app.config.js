const baseConfig = require('./app.json');

/**
 * Dynamic Expo config wrapping app.json as the single source of version truth.
 *
 * When EXPO_PUBLIC_APP_DISTRIBUTION is "testflight" or "appstore":
 * - Strips third-party sideload URL schemes (feather / esign / sidestore / altstore)
 *   to comply with Apple App Review Guidelines 2.4.5 / 2.5.2.
 * - Uses personal bundleIdentifier (EXPO_IOS_BUNDLE_ID or com.aoligei233666.haidaschedule)
 *   so Apple Developer Portal does not conflict with university-owned reverse domains.
 */
const SIDELOAD_ONLY_URL_SCHEMES = new Set([
  'feather',
  'esign',
  'sidestore',
  'altstore',
  'apple-magnifier',
  'livecontainer',
]);

module.exports = () => {
  const dist = (process.env.EXPO_PUBLIC_APP_DISTRIBUTION || 'sideload').toLowerCase();
  const isAppleOfficialStore = dist === 'testflight' || dist === 'appstore';

  const expo = JSON.parse(JSON.stringify(baseConfig.expo));
  expo.ios = expo.ios || {};

  if (isAppleOfficialStore) {
    expo.ios.bundleIdentifier =
      (process.env.EXPO_IOS_BUNDLE_ID || '').trim() || 'com.aoligei233666.haidaschedule';
    if (expo.ios.infoPlist) {
      if (Array.isArray(expo.ios.infoPlist.LSApplicationQueriesSchemes)) {
        const filtered = expo.ios.infoPlist.LSApplicationQueriesSchemes.filter(
          (scheme) => !SIDELOAD_ONLY_URL_SCHEMES.has(String(scheme).toLowerCase())
        );
        if (filtered.length > 0) {
          expo.ios.infoPlist.LSApplicationQueriesSchemes = filtered;
        } else {
          delete expo.ios.infoPlist.LSApplicationQueriesSchemes;
        }
      }
      delete expo.ios.infoPlist.NSUserTrackingUsageDescription;
      expo.ios.infoPlist.ITSAppUsesNonExemptEncryption = false;
    }
  }

  const bundleId = expo.ios.bundleIdentifier || 'cn.edu.gdou.schedule';
  expo.extra = {
    ...(expo.extra || {}),
    eas: {
      ...(expo.extra?.eas || {}),
      build: {
        ...(expo.extra?.eas?.build || {}),
        experimental: {
          ...(expo.extra?.eas?.build?.experimental || {}),
          ios: {
            ...(expo.extra?.eas?.build?.experimental?.ios || {}),
            appExtensions: [
              {
                targetName: 'GdouScheduleWidgetExtension',
                bundleIdentifier: `${bundleId}.widget`,
                entitlements: {
                  'com.apple.security.application-groups': [`group.${bundleId}`],
                },
              },
            ],
          },
        },
      },
    },
  };

  return { expo };
};
