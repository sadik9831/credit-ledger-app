import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { formatDateInputAsTyping, formatDateToDMY, parseDateInput } from '../../utils/dateFilters';
import { countPackOf, countUnitLabel, formatStock, parseNumber, round3, type StockItem } from '../../utils/stock';
import { showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

interface Props {
  items: StockItem[];
  onClose: () => void;
  onSave: (counts: { item: StockItem; counted: number }[], date: Date) => void;
}

/**
 * Today's count for many items in one screen. Only the boxes you fill are saved; each item whose
 * count differs from the app gets one "Stock count" line, so its history still adds up.
 */
export function BulkCountModal({ items, onClose, onSave }: Props) {
  const { colors } = useTheme();
  /** A typed count in the item's own unit: oils / greases are typed in cans / buckets (9.5 = an open can) */
  const countedOf = (item: StockItem, text: string) => round3(parseNumber(text) * (countPackOf(item)?.qty ?? 1));
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [date, setDate] = useState(formatDateToDMY());

  const typed = items
    .map((item) => ({ item, text: (counts[item.id] ?? '').trim() }))
    .filter(({ text }) => text !== '');
  const bad = typed.find(({ text }) => !(parseNumber(text) >= 0));
  const changes = typed.filter(({ item, text }) => countedOf(item, text) !== round3(Number(item.stock) || 0));

  const save = () => {
    if (bad) {
      showMessage('Check the number', `"${bad.text}" for ${bad.item.name} should be a number like 12 or 4.5.`);
      return;
    }
    if (!typed.length) {
      showMessage('Nothing typed', 'Type the count for at least one item.');
      return;
    }
    const when = parseDateInput(date);
    if (!when) {
      showMessage('Check the date', 'Enter the date as DD/MM/YYYY.');
      return;
    }
    onSave(
      typed.map(({ item, text }) => ({ item, counted: countedOf(item, text) })),
      when
    );
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[s.modalContent, { backgroundColor: colors.surface, height: '92%' }]}>
          <Text style={[s.modalTitle, { color: colors.text }]}>Update stock ({items.length} items)</Text>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
            Count what is on the shelf and type it. The app adds or takes away the difference and notes it as
            {' "Stock count" in the item history. Empty boxes are left as they are.'}
            {items.some((item) => countPackOf(item))
              ? ' Oils and greases are typed in cans / buckets (half a can: 0.5).'
              : ''}
          </Text>
          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {items.map((item, index) => {
              const text = counts[item.id] ?? '';
              const n = parseNumber(text);
              const diff = text.trim() && n >= 0 ? round3(countedOf(item, text) - (Number(item.stock) || 0)) : 0;
              return (
                <View
                  key={item.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 9,
                    borderTopWidth: index ? 1 : 0,
                    borderTopColor: colors.border,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text }} numberOfLines={2}>
                      {item.name}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 1 }}>
                      App: {formatStock(item.stock, item)}
                      {diff ? (
                        <Text style={{ color: diff > 0 ? colors.secondary : colors.danger, fontWeight: '700' }}>
                          {`  ${formatStock(diff, item, { sign: true })}`}
                        </Text>
                      ) : null}
                    </Text>
                  </View>
                  <TextInput
                    style={{
                      width: 84,
                      borderWidth: 1,
                      borderRadius: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      textAlign: 'right',
                      fontSize: 15,
                      backgroundColor: colors.inputBg,
                      borderColor: text.trim() ? colors.primary : colors.border,
                      color: colors.text,
                    }}
                    placeholder={countUnitLabel(item)}
                    placeholderTextColor="#999"
                    keyboardType="decimal-pad"
                    value={text}
                    onChangeText={(value) => setCounts((c) => ({ ...c, [item.id]: value }))}
                  />
                </View>
              );
            })}
          </ScrollView>
          <View style={[s.row, { alignItems: 'center', marginTop: 10 }]}>
            <Text style={{ color: colors.textSecondary, fontSize: 12.5, flex: 1 }}>
              {typed.length} typed · {changes.length} change{changes.length === 1 ? '' : 's'}
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 12.5 }}>Counted on</Text>
            <TextInput
              style={[s.input, { marginBottom: 0, width: 118, backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }]}
              keyboardType="number-pad"
              placeholder="DD/MM/YYYY"
              placeholderTextColor="#999"
              value={date}
              onChangeText={(value) => setDate(formatDateInputAsTyping(value))}
            />
          </View>
          <View style={s.buttons}>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
              <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={save}>
              <Text style={[s.buttonText, { color: '#fff' }]}>Save counts</Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
