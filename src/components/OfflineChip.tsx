import { Alert, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useIsOffline } from '../utils/network';

const OFFLINE_HELP =
  'You can keep working without internet:\n\n' +
  '• Add, edit or delete customers, vendors, credits and payments — everything is saved on this phone straight away and balances update at once.\n' +
  '• Entries waiting to upload show "⏳ Saved on phone".\n' +
  '• When the internet is back, everything uploads by itself (even if you closed the app). Transaction numbers (CTN/VTN) and payment splits are finalised then.\n\n' +
  'Needs internet: logging in, and opening a bill photo/PDF that was never opened on this phone.\n\n' +
  'Stay logged in while offline: entries waiting to upload are sent only while you are logged in.';

/** Header badge shown only while the phone is offline; tap it for help. */
export function OfflineChip() {
  const isOffline = useIsOffline();
  if (!isOffline) return null;
  return (
    <TouchableOpacity
      style={styles.chip}
      onPress={() => Alert.alert('📴 Working Offline', OFFLINE_HELP)}
      accessibilityRole="button"
      accessibilityLabel="Offline. Tap for details."
    >
      <Text style={styles.text}>📴 Offline</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  chip: {
    marginRight: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.45)',
  },
  text: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
});
