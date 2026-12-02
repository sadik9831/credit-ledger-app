import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import {
  DEFAULT_GST_RATE,
  FT_PER_M,
  HOSE_BRAND,
  HOSE_GROUP,
  OTHERS_GROUP,
  STOCK_GROUPS,
  STOCK_UNITS,
  formatQty,
  formatRupees,
  parseItemLines,
  parseNumber,
  round2,
  withoutGst,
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
  // How the cp (buying price) is typed: with GST included, and per metre for items sold in feet
  const [cpHasGst, setCpHasGst] = useState(false);
  const [cpPerM, setCpPerM] = useState(false);

  const { items, duplicates } = parseItemLines(text, existingNames);
  // Hoses: Global brand, counted in feet
  const pickGroup = (g: string) => {
    const next = group === g ? '' : g;
    setGroup(next);
    if (next === HOSE_GROUP && unit === 'pcs') setUnit('ft');
  };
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

  const gstForCp = Number.isFinite(parseNumber(gst)) ? parseNumber(gst) : DEFAULT_GST_RATE;
  /** The cp as saved on the item: per its own unit, before GST */
  const cpToSave = (cp: number) => {
    const perUnit = cpPerM && unit === 'ft' ? cp / FT_PER_M : cp;
    return round2(cpHasGst ? withoutGst(perUnit, gstForCp) : perUnit);
  };
  const hasCp = items.some((it) => it.buyPrice);

  const save = () => {
    if (!items.length) {
      showMessage('Nothing to add', duplicates.length ? 'All these names are already in your stock list.' : 'Type one item name per line.');
      return;
    }
    const gstRate = parseNumber(gst);
    onAdd(
      items.map(({ name, qty, buyPrice, sellPrice }) => ({
        fields: {
          ...(buyPrice ? { buyPrice: cpToSave(buyPrice) } : {}),
          ...(sellPrice ? { sellPrice } : {}),
          name,
          group: group || OTHERS_GROUP,
          isService: false,
          ...(group === HOSE_GROUP ? { brand: HOSE_BRAND } : {}),
          unit,
          gstRate: Number.isFinite(gstRate) && gstRate >= 0 ? gstRate : DEFAULT_GST_RATE,
          priceIncludesGst: false,
          source: 'add-many',
        },
        openingQty: qty,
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
              {'One item per line: name, count, cp, sp. Only the name is needed; leave a figure empty with two commas.'}
            </Text>

            <TextInput
              style={[...inputStyle, { minHeight: 140, textAlignVertical: 'top' }]}
              placeholder={'Hose 1/2" R2,100,45,60\nHose 3/8" R2,50\nFerrule 1/2" R2,,9,25'}
              placeholderTextColor="#999"
              multiline
              autoFocus
              autoCorrect={false}
              value={text}
              onChangeText={setText}
            />

            <Text style={[s.label, { color: colors.textSecondary }]}>Group for all of them</Text>
            <View style={s.chips}>
              {STOCK_GROUPS.map((g) => chip(g, group === g, () => pickGroup(g)))}
            </View>
            {group === HOSE_GROUP ? (
              <Text style={[s.hint, { color: colors.textSecondary, marginTop: -4 }]}>{`Brand ${HOSE_BRAND} for all (change it on an item later).`}</Text>
            ) : null}

            <Text style={[s.label, { color: colors.textSecondary }]}>Count and sell in</Text>
            <View style={s.chips}>{STOCK_UNITS.map((u) => chip(u.label, unit === u.id, () => setUnit(u.id)))}</View>

            {hasCp ? (
              <>
                <Text style={[s.label, { color: colors.textSecondary }]}>cp (buying price) is typed</Text>
                <View style={s.chips}>
                  {chip('Before GST', !cpHasGst, () => setCpHasGst(false))}
                  {chip('With GST', cpHasGst, () => setCpHasGst(true))}
                  {unit === 'ft' ? chip('per ft', !cpPerM, () => setCpPerM(false)) : null}
                  {unit === 'ft' ? chip('per m', cpPerM, () => setCpPerM(true)) : null}
                </View>
              </>
            ) : null}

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
                    {it.qty !== undefined ? `  —  count ${formatQty(it.qty, unit)}` : ''}
                    {it.buyPrice ? `  · cp ${formatRupees(cpToSave(it.buyPrice))}/${formatQty(1, unit).replace(/^1 /, '')}` : ''}
                    {it.sellPrice ? `  · sp ${formatRupees(it.sellPrice)}` : ''}
                  </Text>
                ))}
                {items.length > 8 ? (
                  <Text style={[s.noteText, { color: colors.textSecondary }]}>… and {items.length - 8} more</Text>
                ) : null}
              </View>
            )}
            <Text style={[s.hint, { color: colors.textSecondary, marginTop: 0 }]}>
              {'cp = buying price, sp = selling price, per ' + formatQty(1, unit).replace(/^1 /, '') + '. Rack and minimum can be set later on each item.'}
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
