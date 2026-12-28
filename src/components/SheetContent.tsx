import type { PropsWithChildren } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../context/ThemeContext';

export function SheetContent({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  const { colors } = useTheme();
  // Android dialogs can report a smaller inset than the underlying app.
  // Reserve the app's bottom inset plus the button gap, and let the dialog
  // increase that space if needed without adding the navigation bar twice.
  const { bottom } = useSafeAreaInsets();
  return (
    <SafeAreaView
      edges={{ left: 'additive', right: 'additive', bottom: 'maximum' }}
      style={[styles.sheet, style, { backgroundColor: colors.surface, paddingBottom: bottom + 16 }]}
    >
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    maxHeight: '92%',
  },
});
