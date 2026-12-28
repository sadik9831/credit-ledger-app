/**
 * 🎤 button for a text box: opens the listening window and hands back what was said.
 * Place it inside the box's corner (style: { position: 'absolute', right: 6, top: 6 }) and give
 * the box some room on the right (paddingRight: 48).
 */
import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { VoiceInputModal } from './VoiceInputModal';

export interface MicButtonProps {
  /** Title of the listening window, e.g. "Speak the description" */
  title: string;
  hint?: string;
  /** text: choose "as spoken" / "English letters" first; search: use it at once */
  mode?: 'text' | 'search';
  onText: (text: string) => void;
  /** Words the phone should expect: customer / item names, shop words */
  hints?: string[];
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function MicButton({ title, hint, mode = 'text', onText, hints, accessibilityLabel, style }: MicButtonProps) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);

  return (
    <>
      <TouchableOpacity
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        style={[styles.button, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border }, style]}
        hitSlop={6}
      >
        <Text style={styles.icon}>🎤</Text>
      </TouchableOpacity>
      {open ? (
        <VoiceInputModal
          title={title}
          hint={hint}
          mode={mode}
          hints={hints}
          onClose={() => setOpen(false)}
          onResult={(text) => {
            setOpen(false);
            onText(text);
          }}
        />
      ) : null}
    </>
  );
}

/** Adds spoken words after what is already typed */
export function appendSpoken(existing: string, spoken: string): string {
  const before = (existing || '').trimEnd();
  return before ? `${before} ${spoken.trim()}` : spoken.trim();
}

/** Inside a text box's top-right corner */
export const micInBox: ViewStyle = { position: 'absolute', right: 6, top: 6 };

const styles = StyleSheet.create({
  button: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  icon: { fontSize: 17 },
});
