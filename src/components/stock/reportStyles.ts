import { StyleSheet } from 'react-native';

/** Styles shared by the stock report tabs. */
export const reportStyles = StyleSheet.create({
  lead: { fontSize: 12.5, lineHeight: 18, marginBottom: 12 },
  card: { borderWidth: 1, borderRadius: 12, padding: 14 },
  cards: { flexDirection: 'row', gap: 8 },
  cardSmall: { flex: 1, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 10 },
  cardLabel: { fontSize: 11 },
  cardFigure: { fontSize: 16, fontWeight: '800', marginTop: 2 },
  bigFigure: { fontSize: 26, fontWeight: '800', marginVertical: 2 },
  list: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11 },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 26, paddingRight: 12, paddingVertical: 9, borderTopWidth: 1 },
  name: { fontSize: 14, fontWeight: '600' },
  subName: { fontSize: 13, fontWeight: '500' },
  small: { fontSize: 11.5, marginTop: 1, lineHeight: 16 },
  money: { fontSize: 14.5, fontWeight: '800' },
  subMoney: { fontSize: 13, fontWeight: '700' },
  sectionTitle: { fontSize: 11.5, fontWeight: '800', letterSpacing: 0.6, marginTop: 18, marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1 },
  chipText: { fontSize: 12.5, fontWeight: '600' },
  bigButton: { paddingVertical: 13, borderRadius: 10, alignItems: 'center', marginTop: 14 },
  bigButtonText: { color: '#fff', fontWeight: '700', fontSize: 14.5 },
  note: { borderRadius: 10, padding: 10, marginTop: 10 },
});
