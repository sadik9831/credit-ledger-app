import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import {
  formatQty,
  formatRupees,
  formatStock,
  matchesStockSearch,
  parseNumber,
  unitShort,
  type StockItem,
} from '../../utils/stock';
import {
  LENGTH_UNITS,
  assemblyName,
  assemblyParts,
  cardPricePerUnit,
  fittingChoices,
  isHoseItem,
  makeAssembly,
  suggestedAssemblyPrice,
  type HoseAssembly,
  type LengthUnit,
} from '../../utils/hoseAssembly';
import { showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

/** An assembly as a bill line: what it is made of, its name, how many and the price of one. */
export interface AssemblyLine {
  assembly: HoseAssembly;
  name: string;
  quantity: string;
  price: string;
}

interface Props {
  items: StockItem[];
  /** Prices from the cards with GST inside (counter sale; a bill with GST included, or no GST) */
  includeGst: boolean;
  /** An assembly already on the bill, being changed */
  initial?: AssemblyLine;
  onClose: () => void;
  onDone: (line: AssemblyLine) => void;
}

type Picking = { end: 0 | 1 } | 'hose' | null;

/** The fittings of a saved assembly, one per end (one part × 2 = the same on both ends). */
function fittingsOf(assembly?: HoseAssembly): { fittings: [string?, string?]; same: boolean } {
  if (!assembly) return { fittings: [undefined, undefined], same: true };
  const ids = assembly.parts
    .filter((p) => p.role === 'fitting')
    .flatMap((p) => Array(Math.max(1, Math.round(p.qty))).fill(p.itemId) as string[]);
  return { fittings: [ids[0], ids[1]], same: ids[0] === ids[1] };
}

/** The length as it was typed (older bills: in feet). */
function savedLength(assembly?: HoseAssembly): { text: string; unit: LengthUnit } {
  if (!assembly) return { text: '', unit: 'ft' };
  if (assembly.unit && assembly.unit !== 'ft' && Number(assembly.length) > 0) return { text: String(assembly.length), unit: assembly.unit };
  return { text: String(assembly.lengthFt), unit: 'ft' };
}

/**
 * Makes a hose assembly: the hose and its length (feet, inches or metres), a fitting on each end
 * (the fittings include their ferrule), the crimping charge, how many and the price. It goes on
 * the bill as one line.
 */
export function HoseAssemblyModal({ items, includeGst, initial, onClose, onDone }: Props) {
  const { colors } = useTheme();
  const byId = new Map(items.map((i) => [i.id, i]));
  const hoses = items.filter(isHoseItem);
  const crimpService = items.find((i) => i.isService && /crimp/i.test(i.name) && Number(i.sellPrice) > 0);

  const start = fittingsOf(initial?.assembly);
  const startLength = savedLength(initial?.assembly);
  const [hoseId, setHoseId] = useState(() => initial?.assembly.parts.find((p) => p.role === 'hose')?.itemId);
  const [lengthText, setLengthText] = useState(startLength.text);
  const [unit, setUnit] = useState<LengthUnit>(startLength.unit);
  const [fittings, setFittings] = useState<[string?, string?]>(start.fittings);
  const [sameEnds, setSameEnds] = useState(start.same);
  const [chargeText, setChargeText] = useState(() =>
    initial ? (initial.assembly.charge ? String(initial.assembly.charge) : '') : crimpService ? String(crimpService.sellPrice) : ''
  );
  const [qtyText, setQtyText] = useState(initial?.quantity ?? '1');
  // The price and name follow the parts until they are typed (a saved one counts as typed only
  // when it differs from what the parts give)
  const [priceText, setPriceText] = useState(initial?.price ?? '');
  const [priceTyped, setPriceTyped] = useState(
    () => !!initial && parseNumber(initial.price) !== suggestedAssemblyPrice(initial.assembly, byId, includeGst)
  );
  const [nameText, setNameText] = useState(initial?.name ?? '');
  const [nameTyped, setNameTyped] = useState(() => {
    if (!initial) return false;
    const savedHose = byId.get(initial.assembly.parts.find((p) => p.role === 'hose')?.itemId ?? '');
    return !savedHose || initial.name !== assemblyName(savedHose, parseNumber(startLength.text), startLength.unit);
  });
  const [picking, setPicking] = useState<Picking>(initial ? null : 'hose');
  const [search, setSearch] = useState('');

  const hose = hoseId ? byId.get(hoseId) : undefined;
  const length = parseNumber(lengthText);
  const count = parseNumber(qtyText);
  const charge = Math.max(0, parseNumber(chargeText) || 0);
  const usedFittings = sameEnds ? [fittings[0], fittings[0]] : fittings;
  const parts = hose && length > 0 ? assemblyParts(hose, length, unit, usedFittings, byId) : [];
  const suggested = parts.length ? suggestedAssemblyPrice({ parts, charge }, byId, includeGst) : 0;
  const price = priceTyped ? priceText : suggested ? String(suggested) : '';
  const name = nameTyped ? nameText : hose && length > 0 ? assemblyName(hose, length, unit) : '';

  const setFitting = (end: 0 | 1, id: string | undefined) =>
    setFittings((prev) => (end === 0 ? [id, prev[1]] : [prev[0], id]));

  const pickHose = (item: StockItem) => {
    setHoseId(item.id);
    setPicking(null);
    setSearch('');
  };

  const done = () => {
    if (!hose) {
      showMessage('Hose', 'Choose the hose.');
      return;
    }
    if (!(length > 0)) {
      showMessage('Length', 'Type the hose length, e.g. 4 (feet), 18 (inches) or 1.5 (metres).');
      return;
    }
    if (!(count > 0)) {
      showMessage('How many', 'Type how many assemblies, e.g. 1.');
      return;
    }
    if (!(parseNumber(price) > 0)) {
      showMessage('Price', 'Type the price of one assembly.');
      return;
    }
    onDone({
      assembly: makeAssembly(length, unit, parts, charge),
      name: name.trim() || assemblyName(hose, length, unit),
      quantity: String(count),
      price: String(parseNumber(price)),
    });
  };

  const inputStyle = [s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }];
  const label = (text: string) => <Text style={[s.label, { color: colors.textSecondary }]}>{text}</Text>;

  const stockText = (item: StockItem) => (item.isService ? 'Service' : `In stock ${formatStock(item.stock, item)}`);
  // The card price per the item's own unit ("₹60/ft", "₹80/pcs")
  const priceTextOf = (item: StockItem) =>
    Number(item.sellPrice) > 0 ? ` · ${formatRupees(cardPricePerUnit(item, includeGst))}/${unitShort(item.unit)}` : '';

  /** The list to pick from (search box, then rows; "None" for a fitting). */
  const pickList = (choices: StockItem[], onPick: (item: StockItem | undefined) => void, allowNone: boolean, emptyText: string) => {
    const shown = choices.filter((i) => matchesStockSearch(i, search)).slice(0, 8);
    return (
      <View style={{ borderWidth: 1.5, borderColor: colors.primary, borderRadius: 10, padding: 8, marginBottom: 12, backgroundColor: colors.surface }}>
        {choices.length > 6 && (
          <TextInput
            style={[...inputStyle, { marginBottom: 6 }]}
            placeholder="Search name or size…"
            placeholderTextColor="#999"
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
            accessibilityLabel="Search parts"
          />
        )}
        {allowNone && (
          <TouchableOpacity onPress={() => onPick(undefined)} style={{ paddingVertical: 9, paddingHorizontal: 6 }}>
            <Text style={{ fontSize: 13.5, color: colors.textSecondary, fontWeight: '600' }}>None</Text>
          </TouchableOpacity>
        )}
        {shown.map((item) => (
          <TouchableOpacity
            key={item.id}
            onPress={() => onPick(item)}
            style={{ paddingVertical: 9, paddingHorizontal: 6, borderTopWidth: 1, borderTopColor: colors.border }}
          >
            <Text style={{ fontSize: 13.5, fontWeight: '600', color: colors.text }}>{item.name}</Text>
            <Text style={{ fontSize: 11.5, color: (Number(item.stock) || 0) > 0 ? colors.textSecondary : colors.danger }}>
              {stockText(item)}
              {priceTextOf(item)}
            </Text>
          </TouchableOpacity>
        ))}
        {!shown.length && <Text style={{ fontSize: 12, color: colors.textSecondary, padding: 6 }}>{emptyText}</Text>}
      </View>
    );
  };

  /** The fitting chosen for an end, or "Choose fitting"; tapping opens the list */
  const fittingRow = (end: 0 | 1) => {
    const id = fittings[end];
    const item = id ? byId.get(id) : undefined;
    const open = picking !== null && picking !== 'hose' && picking.end === end;
    return (
      <View key={end}>
        <TouchableOpacity
          onPress={() => {
            setPicking(open ? null : { end });
            setSearch('');
          }}
          accessibilityLabel={`${end === 0 ? (sameEnds ? 'Both ends' : 'End A') : 'End B'} fitting`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            borderWidth: 1,
            borderColor: open ? colors.primary : colors.border,
            backgroundColor: colors.card,
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
            marginBottom: open ? 6 : 8,
          }}
        >
          <Text style={{ width: 62, fontSize: 12, color: colors.textSecondary, fontWeight: '600' }}>Fitting</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13.5, fontWeight: '600', color: item ? colors.text : colors.primary }} numberOfLines={1}>
              {item ? item.name : 'Choose fitting'}
            </Text>
            {item ? <Text style={{ fontSize: 11, color: colors.textSecondary }}>{stockText(item)}</Text> : null}
          </View>
          <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 12 }}>{open ? 'Close' : 'Change'}</Text>
        </TouchableOpacity>
        {open &&
          pickList(
            fittingChoices(items, hose),
            (picked) => {
              setFitting(end, picked?.id);
              setPicking(null);
              setSearch('');
            },
            true,
            'No fittings found. Add them in Stock (Fittings group).'
          )}
      </View>
    );
  };

  const short = parts.filter((p) => {
    const item = byId.get(p.itemId);
    return item && count > 0 && p.qty * count > (Number(item.stock) || 0);
  });

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={[s.modalTitle, { color: colors.text }]}>🔧 Hose assembly</Text>
            <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
              One line on the bill. The hose and the fittings go out of stock.
            </Text>

            {/* ---- Hose ---- */}
            {label('Hose')}
            {hose && picking !== 'hose' ? (
              <TouchableOpacity
                onPress={() => {
                  setPicking('hose');
                  setSearch('');
                }}
                accessibilityLabel="Change hose"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.card,
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  marginBottom: 12,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>{hose.name}</Text>
                  <Text style={{ fontSize: 11.5, color: colors.textSecondary }}>
                    {stockText(hose)}
                    {priceTextOf(hose)}
                  </Text>
                </View>
                <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 12 }}>Change</Text>
              </TouchableOpacity>
            ) : hoses.length ? (
              pickList(hoses, (item) => item && pickHose(item), false, 'No hose matches.')
            ) : (
              <View style={[s.note, { backgroundColor: colors.dangerBg }]}>
                <Text style={[s.noteText, { color: colors.danger }]}>
                  No hoses in your stock list. In Stock, put your hoses in the Hose group first.
                </Text>
              </View>
            )}

            {/* ---- Length: feet (the usual), inches or metres ---- */}
            {label('Length')}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <TextInput
                style={[...inputStyle, { flex: 1, marginBottom: 0 }]}
                keyboardType="decimal-pad"
                placeholder={unit === 'in' ? 'e.g. 18' : unit === 'm' ? 'e.g. 1.5' : 'e.g. 4 or 2.5'}
                placeholderTextColor="#999"
                value={lengthText}
                onChangeText={setLengthText}
                accessibilityLabel="Hose length"
              />
              <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: 'hidden' }}>
                {LENGTH_UNITS.map((u) => {
                  const active = unit === u.key;
                  return (
                    <TouchableOpacity
                      key={u.key}
                      onPress={() => setUnit(u.key)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`Length in ${u.label.toLowerCase()}`}
                      style={{ paddingHorizontal: 11, paddingVertical: 10, backgroundColor: active ? colors.primary : colors.surface }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '700', color: active ? '#fff' : colors.text }}>{u.key}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* ---- Ends ---- */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text style={[s.label, { color: colors.textSecondary, marginBottom: 0 }]}>{sameEnds ? 'Both ends' : 'End A'}</Text>
              <TouchableOpacity
                onPress={() => {
                  // End B starts as a copy of End A
                  if (sameEnds) setFittings((prev) => [prev[0], prev[0]]);
                  setSameEnds(!sameEnds);
                  setPicking(null);
                }}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: sameEnds }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 2 }}
              >
                <Text style={{ fontSize: 16, color: colors.primary }}>{sameEnds ? '☑' : '☐'}</Text>
                <Text style={{ fontSize: 12.5, color: colors.text }}>Same on both ends</Text>
              </TouchableOpacity>
            </View>
            {fittingRow(0)}
            {!sameEnds && (
              <>
                <Text style={[s.label, { color: colors.textSecondary, marginTop: 4 }]}>End B</Text>
                {fittingRow(1)}
              </>
            )}

            {/* ---- Charge, count, price ---- */}
            <View style={[s.row, { marginTop: 6 }]}>
              <View style={s.col}>
                {label('Crimping charge ₹')}
                <TextInput
                  style={inputStyle}
                  keyboardType="decimal-pad"
                  placeholder="0"
                  placeholderTextColor="#999"
                  value={chargeText}
                  onChangeText={setChargeText}
                  accessibilityLabel="Crimping charge"
                />
              </View>
              <View style={s.col}>
                {label('How many')}
                <TextInput
                  style={inputStyle}
                  keyboardType="decimal-pad"
                  value={qtyText}
                  onChangeText={setQtyText}
                  accessibilityLabel="How many assemblies"
                />
              </View>
            </View>

            {label(`Price of one ₹${includeGst ? ' (GST inside)' : ''}`)}
            <TextInput
              style={inputStyle}
              keyboardType="decimal-pad"
              placeholder="₹"
              placeholderTextColor="#999"
              value={price}
              onChangeText={(text) => {
                setPriceText(text);
                setPriceTyped(true);
              }}
              accessibilityLabel="Price of one assembly"
            />
            {suggested > 0 ? (
              <Text style={[s.hint, { color: colors.textSecondary }]}>
                {`From the card prices: ${formatRupees(suggested)}`}
                {priceTyped && parseNumber(price) !== suggested ? (
                  <Text
                    style={{ color: colors.primary, fontWeight: '700' }}
                    onPress={() => {
                      setPriceTyped(false);
                      setPriceText('');
                    }}
                  >
                    {`   ↺ Use ${formatRupees(suggested)}`}
                  </Text>
                ) : null}
              </Text>
            ) : null}

            {label('On the bill as')}
            <TextInput
              style={inputStyle}
              placeholder="Hose assembly …"
              placeholderTextColor="#999"
              value={name}
              onChangeText={(text) => {
                setNameText(text);
                setNameTyped(true);
              }}
              accessibilityLabel="Bill line name"
            />

            {/* ---- What goes out of stock ---- */}
            {parts.length > 0 && count > 0 ? (
              <View style={[s.note, { backgroundColor: short.length ? colors.dangerBg : colors.primarySoft }]}>
                <Text style={[s.noteText, { color: colors.text, fontWeight: '700' }]}>
                  {`Out of stock for ${count} assembl${count === 1 ? 'y' : 'ies'}:`}
                </Text>
                {parts.map((p) => {
                  const item = byId.get(p.itemId);
                  const need = p.qty * count;
                  const low = !!item && need > (Number(item.stock) || 0);
                  return (
                    <Text key={`${p.role}-${p.itemId}`} style={[s.noteText, { color: low ? colors.danger : colors.text }]}>
                      {`• ${p.name}: ${formatQty(need, item?.unit)}${item ? ` (${formatStock(item.stock, item)} left)` : ''}`}
                    </Text>
                  );
                })}
                {short.length ? (
                  <Text style={[s.noteText, { color: colors.danger, marginTop: 4 }]}>
                    Less in stock than this needs: it will show CHECK until you count it.
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={s.buttons}>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
                <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={done}>
                <Text style={[s.buttonText, { color: '#fff' }]}>{initial ? 'Save changes' : 'Add to bill'}</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
