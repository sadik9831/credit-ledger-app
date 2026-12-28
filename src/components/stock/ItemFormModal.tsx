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
import {
  DEFAULT_GST_RATE,
  FT_PER_M,
  HOSE_BRAND,
  HOSE_GROUP,
  OTHERS_GROUP,
  ROLL_METRES,
  SALE_PACKS,
  STOCK_UNITS,
  countPackOf,
  formatQty,
  formatStock,
  formatRupees,
  groupPackKind,
  itemNameKey,
  lubricantPack,
  normalizeGroup,
  salePackKind,
  sameGroup,
  parseNumber,
  round2,
  round3,
  tidyItemName,
  unitShort,
  withGroup,
  withoutGst,
  type StockItem,
  type StockUnit,
} from '../../utils/stock';
import type { OpeningStock, StockItemFields } from '../../utils/stockWrites';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { useStockGroups } from '../../hooks/useStockGroups';
import { NewGroupInput } from './NewGroupInput';
import { stockStyles as s } from './stockStyles';

interface Props {
  visible: boolean;
  /** Item being edited; null = new item */
  item: StockItem | null;
  /** All items, to warn about a second item with the same name */
  allItems: StockItem[];
  onClose: () => void;
  onSubmit: (fields: StockItemFields, opening: OpeningStock | null) => void;
  /** Edit mode only */
  onDelete?: () => void;
  /** New item: the group it starts in (one of the user's own groups) */
  defaultGroup?: string;
}

const numText = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : '');
type PackChoice = 'can' | 'bucket';

/**
 * The form. Prices and the opening stock are typed in the unit the item is sold in (per Can for an
 * oil sold by the can); the card stores the buying price per its own unit (per litre).
 */
function initialForm(item: StockItem | null, defaultGroup = '') {
  const packQty = Number(item?.buyUnitQty) || 0;
  const soldByPack = item?.sellUnit === 'pack' && !!(item.buyUnit || '').trim() && packQty > 0;
  const buyPrice = Number(item?.buyPrice);
  // Hoses (sold in feet) are bought in metres: the roll length and buying price are shown per metre
  const feet = item?.unit === 'ft';
  const perMetre = feet && !soldByPack;
  return {
    name: item?.name ?? '',
    isService: !!item?.isService,
    group: item ? normalizeGroup(item.group) : defaultGroup,
    brand: item?.brand ?? '',
    partNo: item?.partNo ?? '',
    size: item?.size ?? '',
    unit: (item?.unit ?? 'pcs') as StockUnit,
    /** Pack it comes in: Can (oil, 20 / 26 L), Roll (hose), Box … */
    buyUnit: item?.buyUnit ?? '',
    /** How much is in one pack, typed in the item's unit — for an item sold in feet, in metres */
    buyUnitQty: packQty > 0 ? String(feet ? round2(packQty / FT_PER_M) : packQty) : '',
    /** Sold by that pack ("1 Can") */
    sellInPack: soldByPack,
    hsn: item?.hsn ?? '',
    gstRate: item ? numText(item.gstRate) : String(DEFAULT_GST_RATE),
    /** Per the unit it is sold in (per Can when sold by the can) */
    buyPrice:
      buyPrice > 0
        ? String(round2(soldByPack ? buyPrice * packQty : perMetre ? buyPrice * FT_PER_M : buyPrice))
        : numText(item?.buyPrice),
    /** The buying price is typed per metre (an item sold in feet) */
    buyPricePerM: perMetre,
    /** The buying price is typed with GST included (only the price with GST is known) */
    buyPriceHasGst: false,
    sellPrice: numText(item?.sellPrice),
    priceIncludesGst: !!item?.priceIncludesGst,
    rack: item?.rack ?? '',
    /** Per can / bucket for an oil / grease counted in them, else in the item's own unit */
    minStock: numText(item?.minStock && countPackOf(item) ? round3(item.minStock / packQty) : item?.minStock),
    openingQty: '',
    openingDate: formatDateToDMY(),
  };
}

type Form = ReturnType<typeof initialForm>;

/** Add / edit an item card: the few things filled every time, the rest under "More details". */
export function ItemFormModal({ visible, item, allItems, onClose, onSubmit, onDelete, defaultGroup }: Props) {
  const { colors } = useTheme();
  const groups = useStockGroups(allItems);
  const [form, setForm] = useState(() => initialForm(item, defaultGroup));
  const [showMore, setShowMore] = useState(false);
  // Fill the form again each time the window opens (new item or another item)
  const openKey = visible ? `open:${item?.id ?? 'new'}` : 'closed';
  const [handledKey, setHandledKey] = useState(openKey);
  if (openKey !== handledKey) {
    setHandledKey(openKey);
    if (visible) {
      setForm(initialForm(item, defaultGroup));
      setShowMore(false);
    }
  }
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  const isNew = !item;
  const ownUnit = unitShort(form.unit);
  const packLabel = form.buyUnit.trim();
  // A roll of a feet item is typed in metres; the card keeps it in feet
  const packInMetres = form.unit === 'ft';
  const packTyped = parseNumber(form.buyUnitQty);
  const packQty = packInMetres ? round3(packTyped * FT_PER_M) : packTyped;
  const hasPack = !form.isService && !!packLabel && packQty > 0;
  // Sold by the can (oil, litres) or bucket (grease, kg): its size is picked on the main page
  const packKind = salePackKind(packLabel);
  const soldByStdPack = form.sellInPack && !!packKind && form.unit === packKind.unit;
  const soldByPack = form.sellInPack && hasPack;
  /** What a price and the stock are typed per: "Can", "ft" */
  const sellLabel = form.sellInPack && packLabel ? packLabel : ownUnit;
  const perM = form.buyPricePerM && form.unit === 'ft' && !soldByPack;
  // Oils / greases sold by the can / bucket are counted in cans / buckets: the low stock alert too
  const countPack = countPackOf({ unit: form.unit, buyUnit: packLabel, buyUnitQty: packQty, sellUnit: soldByPack ? 'pack' : '' });
  const countLabel = countPack?.label ?? ownUnit;

  /** Buying price as saved: per the item's own unit, before GST. */
  const buyPriceToSave = (typed: number, gstRate: number) => {
    if (!(typed > 0)) return typed;
    const converted = soldByPack || perM || form.buyPriceHasGst;
    const perUnit = soldByPack ? typed / packQty : perM ? typed / FT_PER_M : typed;
    const value = form.buyPriceHasGst ? withoutGst(perUnit, Number.isFinite(gstRate) ? gstRate : DEFAULT_GST_RATE) : perUnit;
    // A converted price keeps 4 decimals, so ₹380 per m (₹4,200 per can) comes back exactly when edited
    return converted ? Math.round(value * 10000) / 10000 : round2(value);
  };

  /** "Sold in" chip: a unit, or by the can (litres in 20 / 26 L cans) / bucket (kg, 5 / 10 / 18 kg). */
  const pickSoldIn = (choice: StockUnit | PackChoice) =>
    setForm((f) => {
      const kind = SALE_PACKS.find((p) => p.id === choice);
      if (kind) {
        const fromName = lubricantPack(f.name);
        const size =
          salePackKind(f.buyUnit) === kind && parseNumber(f.buyUnitQty) > 0
            ? f.buyUnitQty
            : fromName?.unit === kind.unit && (kind.id === 'bucket' || fromName.buyUnit === 'Can')
              ? String(fromName.buyUnitQty)
              : '';
        return { ...f, unit: kind.unit, buyUnit: kind.label, buyUnitQty: size, sellInPack: true };
      }
      const unit = choice as StockUnit;
      // Leaving the can / bucket: it is no longer the pack
      if (salePackKind(f.buyUnit)) return { ...f, unit, buyUnit: '', buyUnitQty: '', sellInPack: false };
      // A roll typed in metres for feet, in the unit itself otherwise
      const typed = parseNumber(f.buyUnitQty);
      const buyUnitQty =
        typed > 0 && (unit === 'ft') !== (f.unit === 'ft')
          ? String(round2(unit === 'ft' ? typed / FT_PER_M : typed * FT_PER_M))
          : f.buyUnitQty;
      return { ...f, unit, buyUnitQty, sellInPack: false, buyPricePerM: unit === 'ft' && f.buyPricePerM };
    });

  /** Group chip: a hose gets the Global brand and feet; an oil is sold by the can, a grease by the bucket. */
  const pickGroup = (g: string) => {
    const group = form.group === g ? '' : g;
    const patch: Partial<Form> = { group };
    if (group === HOSE_GROUP) {
      if (!form.brand.trim()) patch.brand = HOSE_BRAND;
      if (isNew && form.unit === 'pcs') patch.unit = 'ft';
      // Hoses are bought in metres
      if (!form.buyPrice.trim()) patch.buyPricePerM = true;
    } else if (form.group === HOSE_GROUP && form.brand.trim() === HOSE_BRAND) {
      patch.brand = '';
    }
    setForm((f) => ({ ...f, ...patch }));
    // No pack yet, or the other one (a can, now a grease): the group's own pack
    const kind = groupPackKind(group);
    const current = salePackKind(form.buyUnit);
    if (kind && !form.isService && (!form.buyUnit.trim() || (current && current !== kind))) pickSoldIn(kind.id);
  };

  const inputStyle = [s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }];

  const save = () => {
    const name = tidyItemName(form.name);
    if (!name) {
      showMessage('Required', 'Please enter the item name.');
      return;
    }
    if (!form.isService && soldByStdPack && packKind && !(packQty > 0)) {
      const sizes = packKind.sizes.map((size) => `${size} ${unitShort(packKind.unit)}`).join(', ');
      showMessage(`${packKind.label} size`, `Choose the ${packKind.label.toLowerCase()} size (${sizes}) or type it.`);
      return;
    }
    const badNumber = Object.entries({
      'GST %': form.gstRate,
      'Buying price': form.buyPrice,
      'Selling price': form.sellPrice,
      'Low stock alert': form.minStock,
      'Stock now': form.openingQty,
      [`1 ${packLabel || 'pack'} =`]: form.buyUnitQty,
    }).find(([, text]) => text.trim() !== '' && !(parseNumber(text) >= 0));
    if (badNumber) {
      showMessage('Check the number', `"${badNumber[0]}" should be a number like 18 or 4.5.`);
      return;
    }
    const gstRate = parseNumber(form.gstRate);
    const buyPrice = buyPriceToSave(parseNumber(form.buyPrice), gstRate);
    // Stock is counted in the item's own unit: 4 cans of 26 L = 104 L
    const openingQty = parseNumber(form.openingQty) * (soldByPack ? packQty : 1);
    const openingDate = parseDateInput(form.openingDate);
    if (isNew && !form.isService && openingQty > 0 && !openingDate) {
      showMessage('Check the date', 'Enter the date the stock was counted as DD/MM/YYYY.');
      return;
    }

    const fields: StockItemFields = {
      name,
      isService: form.isService,
      group: form.isService ? OTHERS_GROUP : form.group || OTHERS_GROUP,
      brand: form.brand,
      partNo: form.partNo,
      size: form.size,
      unit: form.unit,
      buyUnit: form.isService ? '' : form.buyUnit,
      buyUnitQty: form.isService || !packLabel ? undefined : round3(packQty),
      hsn: form.hsn,
      gstRate: Number.isFinite(gstRate) ? gstRate : DEFAULT_GST_RATE,
      buyPrice: form.isService ? undefined : buyPrice,
      sellPrice: parseNumber(form.sellPrice),
      sellUnit: soldByPack ? 'pack' : '',
      priceIncludesGst: form.priceIncludesGst,
      rack: form.isService ? '' : form.rack,
      minStock: form.isService ? undefined : round3(parseNumber(form.minStock) * (countPack?.qty ?? 1)),
    };
    const opening: OpeningStock | null =
      isNew && !form.isService && openingQty > 0 && openingDate
        ? { qty: openingQty, unitCost: buyPrice > 0 ? buyPrice : undefined, date: openingDate }
        : null;

    // Stock is kept as numbers in the item's unit: a new unit does not convert them (10 pcs → 10 kg)
    const stockNow = item && !item.isService ? Number(item.stock) || 0 : 0;
    const submit = () => {
      if (item && stockNow !== 0 && !form.isService && form.unit !== item.unit) {
        confirmAction(
          'Counted in another unit',
          `"${item.name}" has ${formatStock(stockNow, item)} in stock. Its stock lines are not converted: after this change they read ${formatQty(stockNow, form.unit)}.\n\n` +
            `To count it in ${unitShort(form.unit)} from the start: delete the bill (or the stock lines) that brought it in, save this change, then enter that bill again.`,
          'Save anyway',
          () => onSubmit(fields, opening)
        );
        return;
      }
      onSubmit(fields, opening);
    };

    const key = itemNameKey(name);
    const twin = allItems.find((other) => other.id !== item?.id && itemNameKey(other.name) === key);
    if (twin) {
      confirmAction('Same name', `"${twin.name}" is already in your stock list. Save another item with this name?`, 'Save anyway', submit);
      return;
    }
    submit();
  };

  const chip = (label: string, active: boolean, onPress: () => void, key = label) => (
    <TouchableOpacity
      key={key}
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

  /** A small tick line: "☑ Buying price includes GST" */
  const tick = (label: string, checked: boolean, onPress: () => void) => (
    <TouchableOpacity
      key={label}
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 3 }}
    >
      <Text style={{ fontSize: 16, color: colors.primary }}>{checked ? '☑' : '☐'}</Text>
      <Text style={{ fontSize: 12.5, color: colors.text }}>{label}</Text>
    </TouchableOpacity>
  );

  const label = (text: string) => <Text style={[s.label, { color: colors.textSecondary }]}>{text}</Text>;

  // "More details" in one line when closed, so filled values are not hidden
  const moreSummary = [
    form.brand.trim() && `Brand ${form.brand.trim()}`,
    form.gstRate.trim() && `GST ${form.gstRate.trim()}%`,
    form.hsn.trim() && `HSN ${form.hsn.trim()}`,
    form.rack.trim() && `Rack ${form.rack.trim()}`,
    form.minStock.trim() && `Alert below ${form.minStock.trim()} ${countLabel}`,
    hasPack && !soldByStdPack && `1 ${packLabel} = ${packInMetres ? `${packTyped} m` : `${packQty} ${ownUnit}`}`,
    form.priceIncludesGst && 'MRP',
    form.isService && 'Service',
  ]
    .filter(Boolean)
    .join(' · ');

  const showConversion = parseNumber(form.buyPrice) > 0 && (form.buyPriceHasGst || perM);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={[s.modalTitle, { color: colors.text, marginBottom: 12 }]}>{isNew ? 'New item' : 'Edit item'}</Text>

            {label('Item name *')}
            <TextInput
              style={inputStyle}
              placeholder='e.g. Hose 1/2" R2'
              placeholderTextColor="#999"
              value={form.name}
              onChangeText={(name) => set({ name })}
            />

            {label('Group')}
            <View style={s.chips}>
              {withGroup(groups, form.group).map((g) => chip(g, !!form.group && sameGroup(form.group, g), () => pickGroup(g)))}
              <NewGroupInput groups={groups} onAdd={(g) => form.group !== g && pickGroup(g)} />
            </View>

            <View style={s.row}>
              <View style={s.col}>
                {label('Size')}
                <TextInput style={inputStyle} placeholder='e.g. 1/2"' placeholderTextColor="#999" value={form.size} onChangeText={(size) => set({ size })} />
              </View>
              <View style={s.col}>
                {label('Part no.')}
                <TextInput style={inputStyle} placeholder="Optional" placeholderTextColor="#999" value={form.partNo} onChangeText={(partNo) => set({ partNo })} />
              </View>
            </View>

            {!form.isService && (
              <>
                {label('Sold in')}
                <View style={s.chips}>
                  {STOCK_UNITS.map((u) => chip(u.label, !form.sellInPack && form.unit === u.id, () => pickSoldIn(u.id), u.id))}
                  {SALE_PACKS.map((p) => chip(p.label, soldByStdPack && packKind === p, () => pickSoldIn(p.id), p.id))}
                  {form.sellInPack && packLabel && !packKind ? chip(packLabel, true, () => undefined, 'custom-pack') : null}
                </View>
                {form.unit === 'ft' && !form.sellInPack ? (
                  <View style={[s.row, { alignItems: 'center', marginTop: -4, marginBottom: 12 }]}>
                    <Text style={{ fontSize: 12.5, color: colors.textSecondary }}>Roll</Text>
                    {ROLL_METRES.map((m) => {
                      const active = !!packLabel && packTyped === m;
                      return chip(`${m} m`, active, () => set(active ? { buyUnit: '', buyUnitQty: '' } : { buyUnit: packLabel || 'Roll', buyUnitQty: String(m) }), `roll${m}`);
                    })}
                    <TextInput
                      style={[...inputStyle, { flex: 1, marginBottom: 0, paddingVertical: 7 }]}
                      placeholder="other m"
                      placeholderTextColor="#999"
                      keyboardType="decimal-pad"
                      value={ROLL_METRES.includes(packTyped) ? '' : form.buyUnitQty}
                      onChangeText={(buyUnitQty) => set({ buyUnitQty, buyUnit: packLabel || 'Roll' })}
                    />
                  </View>
                ) : null}
                {soldByStdPack && packKind ? (
                  <View style={[s.row, { alignItems: 'center', marginTop: -4, marginBottom: 12 }]}>
                    <Text style={{ fontSize: 12.5, color: colors.textSecondary }}>{`${packKind.label} size`}</Text>
                    {packKind.sizes.map((size) =>
                      chip(`${size} ${unitShort(packKind.unit)}`, packQty === size, () => set({ buyUnitQty: String(size) }), `size${size}`)
                    )}
                    <TextInput
                      style={[...inputStyle, { flex: 1, marginBottom: 0, paddingVertical: 7 }]}
                      placeholder={`other ${unitShort(packKind.unit)}`}
                      placeholderTextColor="#999"
                      keyboardType="decimal-pad"
                      value={packKind.sizes.includes(packQty) ? '' : form.buyUnitQty}
                      onChangeText={(buyUnitQty) => set({ buyUnitQty })}
                    />
                  </View>
                ) : null}
              </>
            )}

            <View style={s.row}>
              <View style={s.col}>
                {label(form.isService ? 'Charge ₹' : `Selling price ₹ per ${sellLabel}`)}
                <TextInput style={inputStyle} placeholder="₹" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.sellPrice} onChangeText={(sellPrice) => set({ sellPrice })} />
              </View>
              {!form.isService && (
                <View style={s.col}>
                  {label(`Buying price ₹ per ${perM ? 'm' : sellLabel}`)}
                  <TextInput style={inputStyle} placeholder="₹" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.buyPrice} onChangeText={(buyPrice) => set({ buyPrice })} />
                </View>
              )}
            </View>
            {!form.isService && (
              <View style={{ marginTop: -6, marginBottom: 10 }}>
                {tick('Buying price includes GST', form.buyPriceHasGst, () => set({ buyPriceHasGst: !form.buyPriceHasGst }))}
                {form.unit === 'ft' && !soldByPack ? tick('Buying price is per metre', form.buyPricePerM, () => set({ buyPricePerM: !form.buyPricePerM })) : null}
                {showConversion ? (
                  <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 2 }}>
                    {`Saved as ${formatRupees(buyPriceToSave(parseNumber(form.buyPrice), parseNumber(form.gstRate)))} per ${ownUnit} before GST.`}
                  </Text>
                ) : null}
              </View>
            )}

            {isNew && !form.isService && (
              <View style={s.row}>
                <View style={s.col}>
                  {label(`Stock now (${sellLabel})`)}
                  <TextInput style={inputStyle} placeholder="Count it, or leave empty" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.openingQty} onChangeText={(openingQty) => set({ openingQty })} />
                </View>
                <View style={s.col}>
                  {soldByPack && parseNumber(form.openingQty) > 0 ? (
                    <Text style={{ fontSize: 12.5, color: colors.textSecondary, marginTop: 30 }}>
                      {`= ${round2(parseNumber(form.openingQty) * packQty)} ${ownUnit}`}
                    </Text>
                  ) : null}
                </View>
              </View>
            )}

            {/* Everything filled less often */}
            <TouchableOpacity
              onPress={() => setShowMore(!showMore)}
              style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 12, marginTop: 2 }}
              accessibilityRole="button"
            >
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.primary }}>
                {showMore ? '▾ Less details' : '▸ More details'}
              </Text>
              {!showMore ? (
                <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                  {moreSummary || 'Brand, GST, HSN, rack, low stock alert, rolls, service'}
                </Text>
              ) : null}
            </TouchableOpacity>

            {showMore && (
              <>
                {!form.isService && (
                  <>
                    {label('Brand')}
                    <TextInput
                      style={inputStyle}
                      placeholder={form.group === HOSE_GROUP ? HOSE_BRAND : 'Optional'}
                      placeholderTextColor="#999"
                      value={form.brand}
                      onChangeText={(brand) => set({ brand })}
                    />
                  </>
                )}

                <View style={s.row}>
                  <View style={s.col}>
                    {label('GST %')}
                    <TextInput style={inputStyle} placeholder="18" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.gstRate} onChangeText={(gstRate) => set({ gstRate })} />
                  </View>
                  <View style={s.col}>
                    {label(form.isService ? 'SAC code' : 'HSN code')}
                    <TextInput style={inputStyle} placeholder="Optional" placeholderTextColor="#999" keyboardType="number-pad" value={form.hsn} onChangeText={(hsn) => set({ hsn })} />
                  </View>
                </View>

                {!form.isService && (
                  <View style={s.row}>
                    <View style={s.col}>
                      {label('Rack / shelf')}
                      <TextInput style={inputStyle} placeholder="e.g. H1" placeholderTextColor="#999" autoCapitalize="characters" value={form.rack} onChangeText={(rack) => set({ rack })} />
                    </View>
                    <View style={s.col}>
                      {label(`Low stock alert (${countLabel})`)}
                      <TextInput style={inputStyle} placeholder="Warn below" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.minStock} onChangeText={(minStock) => set({ minStock })} />
                    </View>
                  </View>
                )}

                {/* Rolls / boxes it is bought in (the can of an oil, the bucket of a grease are set above) */}
                {!form.isService && !soldByStdPack && (
                  <>
                    <View style={s.row}>
                      <View style={s.col}>
                        {label('Bought in (roll, box…)')}
                        <TextInput style={inputStyle} placeholder="e.g. Roll" placeholderTextColor="#999" value={form.buyUnit} onChangeText={(buyUnit) => set({ buyUnit })} />
                      </View>
                      <View style={s.col}>
                        {label(`1 ${packLabel || 'roll'} = (${packInMetres ? 'm' : ownUnit})`)}
                        <TextInput style={inputStyle} placeholder="e.g. 50" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.buyUnitQty} onChangeText={(buyUnitQty) => set({ buyUnitQty })} />
                      </View>
                    </View>
                    {hasPack ? (
                      <View style={{ marginTop: -6, marginBottom: 10 }}>
                        {tick(`Sell by the ${packLabel} (bills show "1 ${packLabel}")`, form.sellInPack, () => set({ sellInPack: !form.sellInPack }))}
                      </View>
                    ) : null}
                  </>
                )}

                <View style={[s.switchRow, { borderColor: colors.border }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.switchText, { color: colors.text }]}>MRP item (price always includes GST)</Text>
                    <Text style={[s.switchSub, { color: colors.textSecondary }]}>Off: GST inside or extra, as each customer is billed</Text>
                  </View>
                  <Switch
                    value={form.priceIncludesGst}
                    onValueChange={(priceIncludesGst) => set({ priceIncludesGst })}
                    trackColor={{ true: colors.primaryLight, false: colors.border }}
                    thumbColor={form.priceIncludesGst ? colors.primary : '#f4f3f4'}
                  />
                </View>

                <View style={[s.switchRow, { borderColor: colors.border }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.switchText, { color: colors.text }]}>Service (labour / work charge)</Text>
                    <Text style={[s.switchSub, { color: colors.textSecondary }]}>A price, but no stock is counted</Text>
                  </View>
                  <Switch
                    value={form.isService}
                    onValueChange={(isService) => set({ isService })}
                    trackColor={{ true: colors.primaryLight, false: colors.border }}
                    thumbColor={form.isService ? colors.primary : '#f4f3f4'}
                  />
                </View>

                {isNew && !form.isService && parseNumber(form.openingQty) > 0 ? (
                  <>
                    {label('Stock counted on')}
                    <TextInput
                      style={inputStyle}
                      placeholder="DD/MM/YYYY"
                      placeholderTextColor="#999"
                      keyboardType="number-pad"
                      value={form.openingDate}
                      onChangeText={(text) => set({ openingDate: formatDateInputAsTyping(text) })}
                    />
                  </>
                ) : null}
              </>
            )}

            <View style={s.buttons}>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
                <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={save}>
                <Text style={[s.buttonText, { color: '#fff' }]}>{isNew ? 'Save item' : 'Save changes'}</Text>
              </TouchableOpacity>
            </View>
            {!isNew && onDelete && (
              <TouchableOpacity style={s.linkButton} onPress={onDelete}>
                <Text style={{ color: colors.danger, fontWeight: '600' }}>Delete this item</Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
