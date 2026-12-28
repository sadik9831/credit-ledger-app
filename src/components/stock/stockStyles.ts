import { StyleSheet } from 'react-native';

/** Styles shared by the stock screens and windows (same look as the rest of the app). */
export const stockStyles = StyleSheet.create({
  // Tapping outside a window (on the dimmed area) closes it
  modalBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  modalSubtitle: { fontSize: 12, marginBottom: 14 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  hint: { fontSize: 11, marginTop: -6, marginBottom: 12 },
  input: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12, borderRadius: 8, fontSize: 14 },
  row: { flexDirection: 'row', gap: 10 },
  col: { flex: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 16, borderWidth: 1 },
  chipText: { fontSize: 12.5, fontWeight: '500' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 12,
  },
  switchText: { flex: 1, fontSize: 13.5, fontWeight: '500' },
  switchSub: { fontSize: 11, marginTop: 1 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 6 },
  button: { flex: 1, paddingVertical: 13, borderRadius: 8, alignItems: 'center' },
  buttonText: { fontWeight: '700', fontSize: 14 },
  linkButton: { alignItems: 'center', paddingVertical: 14, marginTop: 6 },
  pill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, overflow: 'hidden' },
  pillText: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.4 },
  note: { borderRadius: 8, padding: 10, marginBottom: 12 },
  noteText: { fontSize: 12, lineHeight: 17 },
});
