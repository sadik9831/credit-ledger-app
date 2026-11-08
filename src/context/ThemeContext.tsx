import React, { createContext, useContext, useState, useEffect } from 'react';
import { useColorScheme } from '../hooks/use-color-scheme';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemeColors {
  primary: string;
  primaryLight: string;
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

export const lightColors: ThemeColors = {
  primary: '#1E40AF',
  primaryLight: '#3B82F6',
  secondary: '#10B981',
  accent: '#F97316',
  background: '#F8FAFC',
  surface: '#FFFFFF',
  surfaceSecondary: '#F1F5F9',
  text: '#1F2937',
  textSecondary: '#6B7280',
  border: '#E2E8F0',
  card: '#FFFFFF',
  cardCustomer: '#DBEAFE',
  cardVendor: '#DCFCE7',
  cardWarning: '#FEF3C7',
  danger: '#EF4444',
  dangerBg: '#FEE2E2',
  dangerBorder: '#FCA5A5',
  purple: '#8B5CF6',
  inputBg: '#FFFFFF',
  modalOverlay: 'rgba(0, 0, 0, 0.5)',
};

export const darkColors: ThemeColors = {
  primary: '#3B82F6',
  primaryLight: '#60A5FA',
  secondary: '#10B981',
  accent: '#FB923C',
  background: '#0F172A',
  surface: '#1E293B',
  surfaceSecondary: '#334155',
  text: '#F8FAFC',
  textSecondary: '#94A3B8',
  border: '#334155',
  card: '#1E293B',
  cardCustomer: '#1E3A5F',
  cardVendor: '#14432A',
  cardWarning: '#45330B',
  danger: '#F87171',
  dangerBg: '#451A1A',
  dangerBorder: '#7F1D1D',
  purple: '#A78BFA',
  inputBg: '#1E293B',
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

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('light');
  const [hasHydrated, setHasHydrated] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHasHydrated(true);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = window.localStorage.getItem('app_theme_mode') as ThemeMode | null;
        if (saved && (saved === 'light' || saved === 'dark' || saved === 'system')) {
          setModeState(saved);
        }
      }
    } catch {
      // Ignore
    }
  }, []);

  const isDark = hasHydrated && (mode === 'dark' || (mode === 'system' && systemScheme === 'dark'));
  const colors = isDark ? darkColors : lightColors;

  const setMode = (newMode: ThemeMode) => {
    setModeState(newMode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem('app_theme_mode', newMode);
      }
    } catch {
      // localStorage may fail in some environments
    }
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
