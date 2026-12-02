import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import {
  DEFAULT_GST_RATE,
  SERVICE_GROUP,
  STOCK_GROUPS,
  STOCK_UNITS,
  formatQty,
  parseItemLines,
  parseNumber,
  type StockUnit,
} from '../../utils/stock';
import type { StockItemFields } from '../../utils/stockWrites';
import { showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

interface Props {
  existingNames: string[];
  onClose: () => void;
  onAdd: (list: { fields: StockItemFields; openingQty?: number }[]) => void;
}

/** Many new items at once: one per line, all with the same group, unit and GST. */
export function AddManyItemsModal({ existingNames, onClose, onAdd }: Props) {
  const { colors } = useTheme();
  const [text, setText] = useState('');
  const [group, setGroup] = useState('');
  const [unit, setUnit] = useState<StockUnit>('pcs');
  const [gst, setGst] = useState(String(DEFAULT_GST_RATE));

  const { items, duplicates } = parseItemLines(text, existingNames);
  const isService = group === SERVICE_GROUP;
  const inputStyle = [s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }];

  const chip = (label: string, active: boolean, onPress: () => void) => (
    <TouchableOpacity
      key={label}
      onPress={onPress}
      style={[
        s.chip,
        active
          ? { backgroundColor: colors.primary, borderColor: colors.primary }
          : { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <Text style={[s.chipText, { color: active ? '#fff' : colors.text }]}>{label}</Text>
    </TouchableOpacity>
  );

  const save = () => {
    if (!items.length) {
      showMessage('Nothing to add', duplicates.length ? 'All these names are already in your stock list.' : 'Type one item name per line.');
      return;
    }
    const gstRate = parseNumber(gst);
    onAdd(
      items.map(({ name, qty }) => ({
        fields: {
          name,
          group: group || 'Others',
          isService,
          unit,
          gstRate: Number.isFinite(gstRate) && gstRate >= 0 ? gstRate : DEFAULT_GST_RATE,
          priceIncludesGst: false,
          source: 'add-many',
        },
        openingQty: isService ? undefined : qty,
      }))
    );
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[s.modalContent, { backgroundColor: colors.surface }]}>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={[s.modalTitle, { color: colors.text }]}>Add many items</Text>
            <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
              {'One item per line. To add today\'s count too, put it after a comma: Hose 1/2" R2, 50'}
            </Text>

            <TextInput
              style={[...inputStyle, { minHeight: 140, textAlignVertical: 'top' }]}
              placeholder={'Hose 1/2" R2, 50\nHose 3/8" R2, 20\nFerrule 1/2" R2, 100'}
              placeholderTextColor="#999"
              multiline
              autoFocus
              autoCorrect={false}
              value={text}
              onChangeText={setText}
            />

            <Text style={[s.label, { color: colors.textSecondary }]}>Group for all of them</Text>
            <View style={s.chips}>
              {STOCK_GROUPS.map((g) => chip(g, group === g, () => setGroup(group === g ? '' : g)))}
            </View>

            {!isService && (
              <>
                <Text style={[s.label, { color: colors.textSecondary }]}>Count and sell in</Text>
                <View style={s.chips}>{STOCK_UNITS.map((u) => chip(u.label, unit === u.id, () => setUnit(u.id)))}</View>
              </>
            )}

            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>GST %</Text>
                <TextInput style={inputStyle} keyboardType="decimal-pad" value={gst} onChangeText={setGst} placeholder="18" placeholderTextColor="#999" />
              </View>
              <View style={[s.col, { flex: 2 }]} />
            </View>

            {(items.length > 0 || duplicates.length > 0) && (
              <View style={[s.note, { backgroundColor: colors.primarySoft }]}>
                <Text style={[s.noteText, { color: colors.text, fontWeight: '700' }]}>
                  {items.length} new item{items.length === 1 ? '' : 's'}
                  {duplicates.length ? ` · ${duplicates.length} already in the list (left out)` : ''}
                </Text>
                {items.slice(0, 8).map((it) => (
                  <Text key={it.name} style={[s.noteText, { color: colors.textSecondary }]} numberOfLines={1}>
                    • {it.name}
                    {it.qty !== undefined && !isService ? `  —  count ${formatQty(it.qty, unit)}` : ''}
                  </Text>
                ))}
                {items.length > 8 ? (
                  <Text style={[s.noteText, { color: colors.textSecondary }]}>… and {items.length - 8} more</Text>
                ) : null}
              </View>
            )}
            <Text style={[s.hint, { color: colors.textSecondary, marginTop: 0 }]}>
              Prices, rack and minimum can be set later on each item.
            </Text>

            <View style={s.buttons}>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
                <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={save}>
                <Text style={[s.buttonText, { color: '#fff' }]}>{items.length ? `Add ${items.length}` : 'Add'}</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
