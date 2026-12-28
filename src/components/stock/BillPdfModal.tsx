import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { formatDateInputAsTyping, formatDateToDMY, parseDateInput } from '../../utils/dateFilters';
import { useStockGroups } from '../../hooks/useStockGroups';
import { NewGroupInput } from './NewGroupInput';
import {
  withGroup,
  countPackOf,
  formatQty,
  formatStock,
  formatRupees,
  groupPackKind,
  parseNumber,
  pricePerPack,
  round2,
  round3,
  sellPack,
  unitShort,
  type StockItem,
  type StockUnit,
} from '../../utils/stock';
import {
  billLineInItemUnit,
  matchStockItem,
  needsPackSize,
  newItemFromBill,
  type NewBillItem,
  type ParsedBill,
  type ParsedBillItem,
} from '../../utils/billPdf';
import { showMessage } from '../../utils/dialogs';
import { StockItemSuggestions } from './StockItemSuggestions';
import { stockStyles as s } from './stockStyles';

export type BillLineAction = 'stock' | 'new' | 'skip';

export interface BillPdfLine {
  action: BillLineAction;
  hsn?: string;
  /** action 'stock' */
  itemId?: string;
  /** action 'new': the item card to add */
  newItem?: NewBillItem;
  /** Name on the bill (remembered on the stock item, to match it next time) */
  billName: string;
  /** As on the bill (or as corrected) */
  qty: number;
  billUnit?: StockUnit;
  /** The same line by weight / length (180 kg at ₹150 / kg), when the bill gives it */
  alt?: ParsedBillItem['alt'];
  /** Per bill unit, before GST */
  rate: number;
}

export interface BillPdfResult {
  billNo: string;
  date: Date | null;
  total: number | null;
  gstRate: number;
  /** Put the items into stock (turns on "Enter items from this bill" for the vendor) */
  addItems: boolean;
  lines: BillPdfLine[];
}

interface Props {
  bill: ParsedBill;
  stockItems: StockItem[];
  /**
   * 'purchase': fills a vendor's purchase entry (default).
   * 'stock': only adds the items to stock; nothing goes to a vendor's account.
   */
  mode?: 'purchase' | 'stock';
  /** The vendor (purchase), or nothing (stock in) */
  vendorName?: string;
  /** The vendor already has "Enter items from this bill" on */
  vendorItemBills?: boolean;
  /** Read from a photo (the reading is less sure: say so) */
  fromPhoto?: boolean;
  onClose: () => void;
  onApply: (result: BillPdfResult) => void;
}

/** A line being checked: the figures as typed (they can be corrected), the new item's choices */
interface EditLine {
  action: BillLineAction;
  hsn?: string;
  itemId?: string;
  billName: string;
  billUnit?: StockUnit;
  gstRate?: number;
  alt?: ParsedBillItem['alt'];
  /** As read from the bill */
  readQty: number;
  readRate: number;
  qtyText: string;
  rateText: string;
  /** New item: group chosen here (else guessed) and can / bucket size */
  group?: string;
  packText: string;
}

const numberText = (n: number) => String(round3(n));

/** The weight / length of a corrected line: same kg per piece as on the bill */
function altOf(line: EditLine, qty: number, rate: number): ParsedBillItem['alt'] {
  if (!line.alt) return undefined;
  if (qty === line.readQty && rate === line.readRate) return line.alt;
  const per = line.readQty > 0 ? line.alt.qty / line.readQty : 0;
  if (!(per > 0) || !(qty > 0)) return undefined;
  return { qty: round3(qty * per), unit: line.alt.unit, rate: Math.round((rate / per) * 10000) / 10000 };
}

/** What was read from a bill (PDF or photo): checked and corrected here, then used. */
export function BillPdfModal({ bill, stockItems, mode = 'purchase', vendorName, vendorItemBills, fromPhoto, onClose, onApply }: Props) {
  const { colors } = useTheme();
  const groups = useStockGroups(stockItems);
  const stockMode = mode === 'stock';
  const [billNo, setBillNo] = useState(bill.billNo ?? '');
  const [dateText, setDateText] = useState(bill.date ? formatDateToDMY(bill.date) : '');
  const [totalText, setTotalText] = useState(bill.total ? String(bill.total) : '');
  const [gstText, setGstText] = useState(String(bill.gstRate ?? 18));
  const [addItems, setAddItems] = useState(bill.items.length > 0);
  const [lines, setLines] = useState<EditLine[]>(() =>
    bill.items.map((line) => {
      const match = matchStockItem(line.name, stockItems, line.unit);
      return {
        action: match ? 'stock' : 'new',
        itemId: match?.item.id,
        billName: line.name,
        hsn: line.hsn,
        billUnit: line.unit,
        gstRate: line.gstRate,
        alt: line.alt,
        readQty: line.qty,
        readRate: line.rate,
        qtyText: numberText(line.qty),
        rateText: String(round2(line.rate)),
        packText: '',
      };
    })
  );
  const [sureIds] = useState(
    () => new Set(bill.items.map((line) => matchStockItem(line.name, stockItems, line.unit)).filter((m) => m?.sure).map((m) => m!.item.id))
  );
  // Line whose stock item is being picked (search box open)
  const [picking, setPicking] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  // New item whose group is being changed
  const [groupOpen, setGroupOpen] = useState<number | null>(null);

  const byId = new Map(stockItems.map((i) => [i.id, i]));
  const pickable = stockItems.filter((i) => !i.isService);
  const gstRate = Math.max(0, parseNumber(gstText) || 0);
  const adding = stockMode || addItems;

  const qtyOf = (l: EditLine) => parseNumber(l.qtyText);
  const rateOf = (l: EditLine) => parseNumber(l.rateText);
  /** The line as a bill line, with the figures as corrected */
  const parsedOf = (l: EditLine): ParsedBillItem => {
    const qty = qtyOf(l);
    const rate = rateOf(l);
    return { name: l.billName.trim(), hsn: l.hsn, qty, unit: l.billUnit, rate, amount: round2(qty * rate), gstRate: l.gstRate, alt: altOf(l, qty, rate) };
  };
  const newItemOf = (l: EditLine): NewBillItem => {
    const packQty = parseNumber(l.packText);
    return newItemFromBill(parsedOf(l), gstRate, { vendorName, group: l.group, packQty: packQty > 0 ? packQty : undefined });
  };

  const kept = lines.filter((l) => l.action !== 'skip');
  const itemsTotal = round2(kept.reduce((sum, l) => sum + (qtyOf(l) || 0) * (rateOf(l) || 0), 0));
  const withGst = round2(itemsTotal * (1 + gstRate / 100));
  const billTotal = parseNumber(totalText);
  const differs = kept.length > 0 && billTotal > 0 && Math.abs(withGst - billTotal) > 1;

  const setLine = (index: number, patch: Partial<EditLine>) =>
    setLines((list) => list.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  const inputStyle = [s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }];
  const smallInput = [...inputStyle, { marginBottom: 0, paddingVertical: 6, fontSize: 14 }];
  const chip = (label: string, active: boolean, onPress: () => void, key = label) => (
    <TouchableOpacity
      key={key}
      onPress={onPress}
      style={[
        s.chip,
        { paddingVertical: 5 },
        active
          ? { backgroundColor: colors.primary, borderColor: colors.primary }
          : { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <Text style={[s.chipText, { fontSize: 12, color: active ? '#fff' : colors.text }]}>{label}</Text>
    </TouchableOpacity>
  );

  /** "→ Stock +10 Bucket (180 kg) at ₹2,700 per Bucket", "→ Stock +50 ft at ₹36.58 / ft" */
  const intoStockText = (l: EditLine, item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>) => {
    const { qty, unitCost } = billLineInItemUnit(parsedOf(l), item);
    const pack = sellPack(item);
    const packs = pack ? round3(qty / pack.qty) : 0;
    // Oils / greases are counted in cans / buckets: "+10 Bucket (180 kg)"
    const count = countPackOf(item)
      ? `${formatStock(qty, item, { sign: true })} (${formatQty(qty, item.unit)})`
      : `+${formatQty(qty, item.unit)}${pack && packs !== qty ? ` (${packs.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${pack.label})` : ''}`;
    const price = pack ? `${formatRupees(pricePerPack(unitCost, pack.qty))} per ${pack.label}` : `${formatRupees(unitCost)} / ${unitShort(item.unit)}`;
    return `→ Stock ${count} at ${price}`;
  };

  const apply = () => {
    const date = dateText.trim() ? parseDateInput(dateText) : null;
    if (dateText.trim() && !date) {
      showMessage('Check the date', 'Enter the bill date as DD/MM/YYYY.');
      return;
    }
    if (totalText.trim() && !(billTotal > 0)) {
      showMessage('Check the total', 'The bill total should be a number.');
      return;
    }
    if (adding) {
      if (kept.some((l) => !l.billName.trim())) {
        showMessage('Check item names', 'Enter a description for each item you want to keep.');
        return;
      }
      if (kept.some((l) => l.hsn && !/^(?:\d{4}|\d{6}|\d{8})$/.test(l.hsn))) {
        showMessage('Check HSN', 'Use 4, 6 or 8 digits, or clear the HSN field.');
        return;
      }
      const badFigure = kept.find((l) => !(qtyOf(l) > 0) || !(rateOf(l) >= 0));
      if (badFigure) {
        showMessage('Check the figures', `Enter the quantity and rate of "${badFigure.billName}" as numbers.`);
        return;
      }
      const unpicked = kept.find((l) => l.action === 'stock' && !(l.itemId && byId.get(l.itemId)));
      if (unpicked) {
        showMessage('Pick the item', `Choose the stock item for "${unpicked.billName}", or make it a new item.`);
        return;
      }
      const noSize = kept.find((l) => l.action === 'new' && needsPackSize(newItemOf(l), parsedOf(l)));
      if (noSize) {
        const kind = groupPackKind(newItemOf(noSize).group);
        const what = kind?.label.toLowerCase() ?? 'pack';
        showMessage(`${kind?.label ?? 'Pack'} size`, `Choose the ${what} size of "${noSize.billName}", so it can be counted in ${kind ? unitShort(kind.unit) : 'its unit'}.`);
        return;
      }
    }
    onApply({
      billNo: billNo.trim(),
      date,
      total: billTotal > 0 ? billTotal : null,
      gstRate,
      addItems: adding && kept.length > 0,
      lines: kept.map((l) => {
        const parsed = parsedOf(l);
        return {
          action: l.action,
          itemId: l.action === 'stock' ? l.itemId : undefined,
          newItem: l.action === 'new' ? newItemOf(l) : undefined,
          billName: parsed.name,
          hsn: parsed.hsn,
          qty: parsed.qty,
          billUnit: l.billUnit,
          alt: parsed.alt,
          rate: parsed.rate,
        };
      }),
    });
  };

  const title = stockMode ? 'Stock in from a bill' : fromPhoto ? 'Read from the bill photo' : 'Read from the bill PDF';
  const subtitle = stockMode
    ? 'Check the items, then add them to stock. Nothing is written in a vendor’s account.'
    : `Check it, then fill the purchase from ${vendorName ?? 'the vendor'}. You can still change everything before saving.`;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent style={{ height: '92%' }}>
          <Text style={[s.modalTitle, { color: colors.text }]}>{title}</Text>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>{subtitle}</Text>
          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {fromPhoto ? (
              <View style={[s.note, { backgroundColor: colors.cardWarning }]}>
                <Text style={[s.noteText, { color: colors.text }]}>
                  Read from a photo: check every name, quantity and rate against the bill.
                </Text>
              </View>
            ) : null}
            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Bill no</Text>
                <TextInput style={inputStyle} value={billNo} onChangeText={setBillNo} placeholder="Not found" placeholderTextColor="#999" />
              </View>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Bill date</Text>
                <TextInput
                  style={inputStyle}
                  value={dateText}
                  onChangeText={(t) => setDateText(formatDateInputAsTyping(t))}
                  placeholder="DD/MM/YYYY"
                  placeholderTextColor="#999"
                  keyboardType="number-pad"
                />
              </View>
            </View>
            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Bill total (with GST) ₹</Text>
                <TextInput style={inputStyle} value={totalText} onChangeText={setTotalText} placeholder="Not found" placeholderTextColor="#999" keyboardType="decimal-pad" />
              </View>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>GST %</Text>
                <TextInput style={inputStyle} value={gstText} onChangeText={setGstText} keyboardType="decimal-pad" />
              </View>
            </View>

            {lines.length === 0 ? (
              <View style={[s.note, { backgroundColor: colors.surfaceSecondary }]}>
                <Text style={[s.noteText, { color: colors.text }]}>
                  No item list was found on this bill, so only the bill no, date and amount are filled.
                </Text>
              </View>
            ) : (
              <>
                {!stockMode && !vendorItemBills && (
                  <View style={[s.switchRow, { borderColor: colors.border }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.switchText, { color: colors.text }]}>Add these items to stock</Text>
                      <Text style={[s.switchSub, { color: colors.textSecondary }]}>
                        {`Turns on "📦 Enter items from this bill" for ${vendorName ?? 'this vendor'}.`}
                      </Text>
                    </View>
                    <Switch
                      value={addItems}
                      onValueChange={setAddItems}
                      trackColor={{ true: colors.primaryLight, false: colors.border }}
                      thumbColor={addItems ? colors.primary : '#f4f3f4'}
                    />
                  </View>
                )}

                <Text style={[s.label, { color: colors.textSecondary }]}>{`Items on the bill (${lines.length})`}</Text>
                {lines.map((line, index) => {
                  const item = line.itemId ? byId.get(line.itemId) : undefined;
                  const billUnit = line.billUnit ? unitShort(line.billUnit) : '';
                  const qty = qtyOf(line);
                  const rate = rateOf(line);
                  const alt = altOf(line, qty, rate);
                  const newItem = line.action === 'new' ? newItemOf(line) : undefined;
                  const sizeKind = newItem ? groupPackKind(newItem.group) : undefined;
                  // Can / bucket size not in the name: asked (needed when the bill does not give litres / kg)
                  const askSize = !!newItem && !!sizeKind && newItem.sellUnit === 'pack' && (!newItem.buyUnitQty || parseNumber(line.packText) > 0);
                  const target = line.action === 'stock' ? item : newItem;
                  const figuresOk = qty > 0 && rate >= 0;
                  return (
                    <View
                      key={index}
                      style={{
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: line.action === 'skip' ? colors.surfaceSecondary : colors.card,
                        borderRadius: 10,
                        padding: 10,
                        marginBottom: 8,
                        opacity: line.action === 'skip' ? 0.6 : 1,
                      }}
                    >
                      {newItem ? (
                        <TextInput
                          style={[...smallInput, { fontWeight: '700' }]}
                          value={line.billName}
                          onChangeText={(billName) => setLine(index, { billName })}
                          accessibilityLabel={`Item ${index + 1} description and size`}
                          placeholder="Item name and size"
                          multiline
                        />
                      ) : (
                        <Text style={{ fontSize: 13.5, fontWeight: '700', color: colors.text }}>{line.billName}</Text>
                      )}
                      {line.hsn !== undefined ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                          <Text style={{ color: colors.textSecondary, fontSize: 12 }}>HSN</Text>
                          <TextInput
                            style={[...smallInput, { width: 106 }]}
                            value={line.hsn}
                            onChangeText={(hsn) => setLine(index, { hsn: hsn.replace(/\D/g, '') })}
                            maxLength={8}
                            keyboardType="number-pad"
                            accessibilityLabel={'HSN of ' + line.billName}
                          />
                        </View>
                      ) : null}

                      {/* Quantity × rate, as on the bill: corrected here when it was read wrong */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                        <TextInput
                          style={[...smallInput, { flex: 0.7, minWidth: 44 }]}
                          value={line.qtyText}
                          onChangeText={(qtyText) => setLine(index, { qtyText })}
                          keyboardType="decimal-pad"
                          accessibilityLabel={`Quantity of ${line.billName}`}
                        />
                        <Text style={{ fontSize: 12.5, color: colors.textSecondary }}>{`${billUnit ? `${billUnit} ` : ''}× ₹`}</Text>
                        <TextInput
                          style={[...smallInput, { flex: 1, minWidth: 64 }]}
                          value={line.rateText}
                          onChangeText={(rateText) => setLine(index, { rateText })}
                          keyboardType="decimal-pad"
                          accessibilityLabel={`Rate of ${line.billName}`}
                        />
                        <Text style={{ flex: 1, fontSize: 12.5, color: colors.textSecondary, textAlign: 'right' }}>
                          {figuresOk ? `= ${formatRupees(qty * rate)}` : ''}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 3 }}>
                        {'Rate before GST'}
                        {alt ? ` · = ${formatQty(alt.qty, alt.unit)} × ${formatRupees(alt.rate)} / ${unitShort(alt.unit)}` : ''}
                      </Text>

                      {adding && (
                        <>
                          <View style={[s.chips, { marginTop: 8, marginBottom: 6 }]}>
                            {chip('In my stock', line.action === 'stock', () => {
                              setLine(index, { action: 'stock' });
                              if (!line.itemId) {
                                setPicking(index);
                                setSearch('');
                              }
                            }, 'stock')}
                            {chip('New item', line.action === 'new', () => setLine(index, { action: 'new' }), 'new')}
                            {chip('Skip', line.action === 'skip', () => setLine(index, { action: 'skip' }), 'skip')}
                          </View>
                          {line.action === 'stock' && item ? (
                            <Text style={{ fontSize: 12.5, color: colors.text }}>
                              {'✓ '}
                              <Text style={{ fontWeight: '700' }}>{item.name}</Text>
                              {` · in stock ${formatStock(item.stock, item)}`}
                              {sureIds.has(item.id) ? '' : ' · best guess, check it'}
                              {'  '}
                              <Text
                                style={{ color: colors.primary, fontWeight: '700' }}
                                onPress={() => {
                                  setPicking(index);
                                  setSearch('');
                                }}
                              >
                                Change
                              </Text>
                            </Text>
                          ) : null}
                          {newItem ? (
                            <Text style={{ fontSize: 12.5, color: colors.text }}>
                              {`＋ New item "${newItem.name}" · ${newItem.group} · counted in ${unitShort(newItem.unit)}  `}
                              <Text style={{ color: colors.primary, fontWeight: '700' }} onPress={() => setGroupOpen(groupOpen === index ? null : index)}>
                                {groupOpen === index ? 'Done' : 'Change group'}
                              </Text>
                            </Text>
                          ) : null}
                          {newItem && groupOpen === index ? (
                            <View style={[s.chips, { marginTop: 6, marginBottom: 2 }]}>
                              {withGroup(groups, newItem.group).map((g) =>
                                chip(g, newItem.group === g, () => setLine(index, { group: g, packText: '' }), `g-${g}`)
                              )}
                              <NewGroupInput groups={groups} onAdd={(g) => setLine(index, { group: g, packText: '' })} />
                            </View>
                          ) : null}
                          {askSize && sizeKind ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}>
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  color: needsPackSize(newItem, parsedOf(line)) ? colors.danger : colors.textSecondary,
                                  fontWeight: '600',
                                }}
                              >
                                {`${sizeKind.label} size`}
                              </Text>
                              {sizeKind.sizes.map((size) =>
                                chip(`${size} ${unitShort(sizeKind.unit)}`, parseNumber(line.packText) === size, () => setLine(index, { packText: String(size) }), `size-${size}`)
                              )}
                              <TextInput
                                style={[...smallInput, { width: 78 }]}
                                placeholder={`other ${unitShort(sizeKind.unit)}`}
                                placeholderTextColor="#999"
                                keyboardType="decimal-pad"
                                value={sizeKind.sizes.includes(parseNumber(line.packText)) ? '' : line.packText}
                                onChangeText={(packText) => setLine(index, { packText })}
                              />
                            </View>
                          ) : null}
                          {target && line.action !== 'skip' && figuresOk && !(newItem && needsPackSize(newItem, parsedOf(line))) ? (
                            <Text style={{ fontSize: 12, color: colors.primary, fontWeight: '600', marginTop: 5 }}>{intoStockText(line, target)}</Text>
                          ) : null}
                          {picking === index && line.action === 'stock' ? (
                            <View style={{ marginTop: 8 }}>
                              <TextInput
                                style={[inputStyle, { borderStyle: 'dashed', borderColor: colors.primary }]}
                                placeholder="Type the stock item's name…"
                                placeholderTextColor={colors.primary}
                                value={search}
                                onChangeText={setSearch}
                                autoFocus
                                autoCorrect={false}
                              />
                              <StockItemSuggestions
                                items={pickable}
                                typed={search}
                                priceKind="buy"
                                onPick={(picked) => {
                                  setLine(index, { action: 'stock', itemId: picked.id });
                                  setPicking(null);
                                  setSearch('');
                                }}
                              />
                            </View>
                          ) : null}
                        </>
                      )}
                    </View>
                  );
                })}

                {adding && kept.length > 0 ? (
                  <View style={[s.note, { backgroundColor: differs ? colors.cardWarning : colors.primarySoft }]}>
                    <Text style={[s.noteText, { color: colors.text }]}>
                      {`Items ${formatRupees(itemsTotal)} + GST ${gstRate}% = ${formatRupees(withGst)}`}
                      {billTotal > 0 ? `\nBill total: ${formatRupees(billTotal)}` : ''}
                      {differs ? '\nThese differ: check the items, the GST % or the total (a round off or discount on the bill).' : ''}
                    </Text>
                  </View>
                ) : null}
              </>
            )}
          </ScrollView>

          <View style={s.buttons}>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
              <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={apply}>
              <Text style={[s.buttonText, { color: '#fff' }]}>{stockMode ? 'Add to stock' : 'Fill the purchase'}</Text>
            </TouchableOpacity>
          </View>
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
