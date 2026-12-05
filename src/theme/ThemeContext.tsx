import React, { createContext, useContext, useEffect, useMemo } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';
import { invokeNativeBridge } from '../services/gdouNativeBridge';
import { ThemePreference } from '../types/models';
import {
  AppColorPalette,
  COURSE_PALETTE_DARK,
  COURSE_PALETTE_LIGHT,
  CourseColorTheme,
  DARK_COLORS,
  LIGHT_COLORS,
} from './colors';

export interface AppThemeValue {
  isDark: boolean;
  preference: ThemePreference;
  colors: AppColorPalette;
  coursePalette: CourseColorTheme[];
}

const ThemeContext = createContext<AppThemeValue>({
  isDark: false,
  preference: 'system',
  colors: LIGHT_COLORS,
  coursePalette: COURSE_PALETTE_LIGHT,
});

export const AppThemeProvider: React.FC<{
  preference?: ThemePreference;
  children: React.ReactNode;
}> = ({ preference = 'system', children }) => {
  const systemScheme = useColorScheme();

  // Synchronize React Native Appearance and native iOS UIWindow.overrideUserInterfaceStyle
  // so UIKit Alerts, Keyboard, PHPicker, Share Sheet, and pageSheet modals match in-app theme.
  useEffect(() => {
    try {
      if (typeof Appearance?.setColorScheme === 'function') {
        Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference);
      }
    } catch {
      // Safe no-op on unsupported environments
    }
    if (Platform.OS === 'ios' || Platform.OS === 'android') {
      void invokeNativeBridge({
        action: 'theme/set-interface-style',
        payload: { style: preference },
        timeoutMs: 3_000,
      }).catch(() => {
        // Older native bases without theme/set-interface-style safely ignore
      });
    }
  }, [preference]);

  const value = useMemo<AppThemeValue>(() => {
    const isDark =
      preference === 'dark' || (preference === 'system' && systemScheme === 'dark');
    return {
      isDark,
      preference,
      colors: isDark ? DARK_COLORS : LIGHT_COLORS,
      coursePalette: isDark ? COURSE_PALETTE_DARK : COURSE_PALETTE_LIGHT,
    };
  }, [preference, systemScheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useAppTheme(): AppThemeValue {
  return useContext(ThemeContext);
}
