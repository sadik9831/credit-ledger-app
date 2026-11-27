import React, { createContext, useContext, useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useColorScheme } from '../hooks/use-color-scheme';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemeColors {
  primary: string;
  primaryLight: string;
  /** Pale primary background: selected rows, icon circles, active menu item */
  primarySoft: string;
  /** Stronger primary tint: pills and tags */
  primaryTint: string;
  /** Secondary text on a primary-coloured header */
  onPrimaryMuted: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
  surfaceSecondary: string;
  text: string;
  textSecondary: string;
  border: string;
  card: string;
  cardCustomer: string;
  cardVendor: string;
  cardWarning: string;
  danger: string;
  dangerBg: string;
  dangerBorder: string;
  purple: string;
  inputBg: string;
  modalOverlay: string;
}

// "Teal Ledger" theme. Red (danger) always means money owed, green (secondary) money received.
export const lightColors: ThemeColors = {
  primary: '#0E5E5A',
  primaryLight: '#14837C',
  primarySoft: '#E3F1EF',
  primaryTint: '#D5ECE9',
  onPrimaryMuted: '#CDE7E4',
  secondary: '#13894F',
  accent: '#C96A0A',
  background: '#F2F6F5',
  surface: '#FFFFFF',
  surfaceSecondary: '#E9F0EF',
  text: '#15302E',
  textSecondary: '#5E716F',
  border: '#DCE6E4',
  card: '#FFFFFF',
  cardCustomer: '#D5ECE9',
  cardVendor: '#DDF3E4',
  cardWarning: '#FDF0D5',
  danger: '#D9342B',
  dangerBg: '#FDE4E2',
  dangerBorder: '#F5A9A3',
  purple: '#7C5CD6',
  inputBg: '#FFFFFF',
  modalOverlay: 'rgba(0, 0, 0, 0.5)',
};

export const darkColors: ThemeColors = {
  primary: '#178E86',
  primaryLight: '#3FB8AD',
  primarySoft: '#173A37',
  primaryTint: '#1C4A46',
  onPrimaryMuted: '#D7EEEB',
  secondary: '#34C68A',
  accent: '#F0A43C',
  background: '#0B1514',
  surface: '#13211F',
  surfaceSecondary: '#1B2E2B',
  text: '#E8F1EF',
  textSecondary: '#8FA6A2',
  border: '#23332F',
  card: '#13211F',
  cardCustomer: '#173A37',
  cardVendor: '#16382A',
  cardWarning: '#3D3010',
  danger: '#F2675E',
  dangerBg: '#3F1A18',
  dangerBorder: '#7F2A24',
  purple: '#A78BFA',
  inputBg: '#13211F',
  modalOverlay: 'rgba(0, 0, 0, 0.75)',
};

interface ThemeContextType {
  mode: ThemeMode;
  isDark: boolean;
  colors: ThemeColors;
  setMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType>({
  mode: 'light',
  isDark: false,
  colors: lightColors,
  setMode: () => {},
  toggleTheme: () => {},
});

// Saved on the device (phone storage on Android/iOS, localStorage on the web)
const STORAGE_KEY = 'app_theme_mode';
const isThemeMode = (value: unknown): value is ThemeMode =>
  value === 'light' || value === 'dark' || value === 'system';

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('light');
  const [hasHydrated, setHasHydrated] = useState(false);

  // Restore the saved light/dark choice when the app starts
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((saved) => {
        if (!cancelled && isThemeMode(saved)) setModeState(saved);
      })
      .catch(() => {
        // Storage unavailable: keep the default
      })
      .finally(() => {
        if (!cancelled) setHasHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isDark = hasHydrated && (mode === 'dark' || (mode === 'system' && systemScheme === 'dark'));
  const colors = isDark ? darkColors : lightColors;

  const setMode = (newMode: ThemeMode) => {
    setModeState(newMode);
    AsyncStorage.setItem(STORAGE_KEY, newMode).catch(() => {
      // Not saved: the choice still applies until the app is closed
    });
  };

  const toggleTheme = () => {
    setMode(isDark ? 'light' : 'dark');
  };

  return (
    <ThemeContext.Provider value={{ mode, isDark, colors, setMode, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
