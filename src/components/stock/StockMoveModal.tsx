import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { formatDateInputAsTyping, formatDateToDMY, parseDateInput } from '../../utils/dateFilters';
import {
  MOVE_REASONS,
  countPackOf,
  defaultBuyChoice,
  formatStock,
  formatRupees,
  gstRateOf,
  parseNumber,
  pricePerPack,
  round2,
  round3,
  saleUnitChoices,
  unitChoiceLabel,
  unitChoices,
  unitShort,
  withoutGst,
  type StockItem,
} from '../../utils/stock';
import type { NewStockMove } from '../../utils/stockWrites';
import { showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

export type MoveKind = 'in' | 'out' | 'adjust';

interface Props {
  visible: boolean;
  kind: MoveKind;
  item: StockItem;
  onClose: () => void;
  onSubmit: (move: NewStockMove) => void;
}

const TITLES: Record<MoveKind, string> = {
  in: 'Stock in',
  out: 'Stock out',
  adjust: 'Adjust stock',
};

/**
 * Stock in / stock out / adjust (to what was counted), for changes that have no bill.
 * Adjust writes the difference, so the history always adds up.
 */
export function StockMoveModal({ visible, kind, item, onClose, onSubmit }: Props) {
  const { colors } = useTheme();
  const unit = unitShort(item.unit);
  // An oil / grease sold by the can / bucket is counted in cans / buckets (loose litres can be typed too)
  const countPack = countPackOf(item);
  // Stock in can be typed in metres (an item sold in feet) or in its buying unit (rolls)
  const choices =
    kind === 'in' ? unitChoices(item) : countPack ? saleUnitChoices(item) : unitChoices(undefined).map((c) => ({ ...c, label: unit }));
  const factorOf = (id: string) => choices.find((c) => c.id === id)?.factor ?? 1;

  const blank = () => {
    const unitChoice = kind === 'in' ? defaultBuyChoice(item) : countPack ? 'buy' : '';
    const buyPrice = Number(item.buyPrice) || 0;
    return {
    qty: '',
    unitChoice,
    /** The price is typed with GST included */
    priceHasGst: false,
    price: buyPrice ? String(round2(buyPrice * factorOf(unitChoice))) : '',
    reason: MOVE_REASONS[kind][0],
    note: '',
    date: formatDateToDMY(),
    };
  };
  const [form, setForm] = useState(blank);
  const openKey = visible ? `${kind}:${item.id}` : 'closed';
  const [handledKey, setHandledKey] = useState(openKey);
  if (openKey !== handledKey) {
    setHandledKey(openKey);
    if (visible) setForm(blank());
  }
  const set = (patch: Partial<ReturnType<typeof blank>>) => setForm((f) => ({ ...f, ...patch }));

  const stock = round3(Number(item.stock) || 0);
  const typed = parseNumber(form.qty);
  const choice = choices.find((c) => c.id === form.unitChoice) ?? choices[0];
  const factor = choice.factor;
  const typedUnit = choice.label;
  // Change in stock, in the item's unit
  const change = !(typed >= 0)
    ? NaN
    : kind === 'adjust'
      ? round3(typed * factor - stock)
      : round3(typed * factor * (kind === 'out' ? -1 : 1));
  const priceTyped = parseNumber(form.price);
  const unitCost =
    kind === 'in' && priceTyped > 0
      ? (form.priceHasGst ? withoutGst(priceTyped, gstRateOf(item)) : priceTyped) / factor
      : undefined;

  /** Another unit: the price follows (₹36.58 per ft → ₹120 per m). */
  const changeUnit = (unitChoice: string) => {
    const price = parseNumber(form.price);
    set({
      unitChoice,
      ...(price > 0 ? { price: String(round2((price * factorOf(unitChoice)) / factor)) } : {}),
    });
  };

  const save = () => {
    if (!(typed >= 0) || (kind !== 'adjust' && typed === 0)) {
      showMessage('Quantity', kind === 'adjust' ? 'Type the quantity you counted.' : 'Type how many.');
      return;
    }
    if (kind === 'adjust' && change === 0) {
      showMessage('Nothing to change', `The app already shows ${formatStock(stock, item)}.`);
      return;
    }
    if (form.price.trim() && !(priceTyped >= 0)) {
      showMessage('Check the price', 'The price should be a number.');
      return;
    }
    const date = parseDateInput(form.date);
    if (!date) {
      showMessage('Check the date', 'Enter the date as DD/MM/YYYY.');
      return;
    }
    onSubmit({
      type: kind,
      qty: change,
      unitCost,
      reason: form.reason,
      note: form.note.trim() || undefined,
      date,
    });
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

  const after = Number.isFinite(change) ? round3(stock + change) : stock;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={[s.modalTitle, { color: colors.text }]}>{TITLES[kind]}</Text>
            <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
              {item.name} · now {formatStock(stock, item)}
            </Text>

            {choices.length > 1 && (
              <View style={s.chips}>
                {choices.map((c) => chip(unitChoiceLabel(c, item), c.id === choice.id, () => changeUnit(c.id)))}
              </View>
            )}

            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>
                  {kind === 'adjust' ? `You counted (${typedUnit})` : `How many (${typedUnit})`}
                </Text>
                <TextInput
                  style={inputStyle}
                  placeholder="0"
                  placeholderTextColor="#999"
                  keyboardType="decimal-pad"
                  autoFocus
                  value={form.qty}
                  onChangeText={(qty) => set({ qty })}
                />
              </View>
              {kind === 'in' && (
                <View style={s.col}>
                  <Text style={[s.label, { color: colors.textSecondary }]}>
                    Buying price per {typedUnit}
                    {form.priceHasGst ? ' (with GST)' : ''}
                  </Text>
                  <TextInput
                    style={inputStyle}
                    placeholder="₹ (optional)"
                    placeholderTextColor="#999"
                    keyboardType="decimal-pad"
                    value={form.price}
                    onChangeText={(price) => set({ price })}
                  />
                </View>
              )}
            </View>

            {kind === 'in' && (
              <View style={s.chips}>
                {chip('Price before GST', !form.priceHasGst, () => set({ priceHasGst: false }))}
                {chip(`Price with GST (${gstRateOf(item)}%)`, form.priceHasGst, () => set({ priceHasGst: true }))}
              </View>
            )}

            {Number.isFinite(change) && change !== 0 && (
              <View
                style={[
                  s.note,
                  { backgroundColor: after < 0 ? colors.cardWarning : colors.primarySoft },
                ]}
              >
                <Text style={[s.noteText, { color: colors.text }]}>
                  {kind === 'adjust' ? 'Difference ' : 'Change '}
                  <Text style={{ fontWeight: '700', color: change > 0 ? colors.secondary : colors.danger }}>
                    {formatStock(change, item, { sign: true })}
                  </Text>
                  {`  →  stock ${formatStock(after, item)}`}
                  {unitCost
                    ? `\nBuying price ${countPack ? `${formatRupees(pricePerPack(unitCost, countPack.qty))} per ${countPack.label}` : `${formatRupees(unitCost)} per ${unit}`} before GST`
                    : ''}
                  {after < 0 ? '\nStock will go below zero and show CHECK until you count it.' : ''}
                </Text>
              </View>
            )}

            <Text style={[s.label, { color: colors.textSecondary }]}>Reason</Text>
            <View style={s.chips}>
              {MOVE_REASONS[kind].map((r) => chip(r, form.reason === r, () => set({ reason: r })))}
            </View>

            <View style={s.row}>
              <View style={[s.col, { flex: 2 }]}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Note</Text>
                <TextInput
                  style={inputStyle}
                  placeholder="Optional"
                  placeholderTextColor="#999"
                  value={form.note}
                  onChangeText={(note) => set({ note })}
                />
              </View>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Date</Text>
                <TextInput
                  style={inputStyle}
                  placeholder="DD/MM/YYYY"
                  placeholderTextColor="#999"
                  keyboardType="number-pad"
                  value={form.date}
                  onChangeText={(text) => set({ date: formatDateInputAsTyping(text) })}
                />
              </View>
            </View>

            <View style={s.buttons}>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
                <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={save}>
                <Text style={[s.buttonText, { color: '#fff' }]}>Save</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
