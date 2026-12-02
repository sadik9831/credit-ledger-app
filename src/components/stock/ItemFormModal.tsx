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
import { formatDateInputAsTyping, formatDateToDMY, parseDateInput } from '../../utils/dateFilters';
import {
  DEFAULT_GST_RATE,
  FT_PER_M,
  HOSE_BRAND,
  HOSE_GROUP,
  OTHERS_GROUP,
  STOCK_GROUPS,
  STOCK_UNITS,
  formatRupees,
  itemNameKey,
  normalizeGroup,
  parseNumber,
  round2,
  tidyItemName,
  unitShort,
  withoutGst,
  type StockItem,
  type StockUnit,
} from '../../utils/stock';
import type { OpeningStock, StockItemFields } from '../../utils/stockWrites';
import { confirmAction, showMessage } from '../../utils/dialogs';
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
}

const numText = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : '');

function initialForm(item: StockItem | null) {
  return {
    name: item?.name ?? '',
    isService: !!item?.isService,
    group: item ? normalizeGroup(item.group) : '',
    brand: item?.brand ?? '',
    partNo: item?.partNo ?? '',
    size: item?.size ?? '',
    unit: (item?.unit ?? 'pcs') as StockUnit,
    buyUnit: item?.buyUnit ?? '',
    buyUnitQty: numText(item?.buyUnitQty),
    hsn: item?.hsn ?? '',
    gstRate: item ? numText(item.gstRate) : String(DEFAULT_GST_RATE),
    buyPrice: numText(item?.buyPrice),
    /** The buying price is typed per metre (for an item sold in feet) */
    buyPricePerM: false,
    /** The buying price is typed with GST included (only the price with GST is known) */
    buyPriceHasGst: false,
    sellPrice: numText(item?.sellPrice),
    priceIncludesGst: !!item?.priceIncludesGst,
    rack: item?.rack ?? '',
    minStock: numText(item?.minStock),
    openingQty: '',
    openingDate: formatDateToDMY(),
  };
}

/** Add / edit an item card. */
export function ItemFormModal({ visible, item, allItems, onClose, onSubmit, onDelete }: Props) {
  const { colors } = useTheme();
  const [form, setForm] = useState(() => initialForm(item));
  // Fill the form again each time the window opens (new item or another item)
  const openKey = visible ? `open:${item?.id ?? 'new'}` : 'closed';
  const [handledKey, setHandledKey] = useState(openKey);
  if (openKey !== handledKey) {
    setHandledKey(openKey);
    if (visible) setForm(initialForm(item));
  }
  const set = (patch: Partial<ReturnType<typeof initialForm>>) => setForm((f) => ({ ...f, ...patch }));

  const isNew = !item;
  const unit = unitShort(form.unit);
  const perM = form.buyPricePerM && form.unit === 'ft';

  /** Buying price as saved: per item unit, before GST (typed per metre and/or with GST). */
  const buyPriceToSave = (typed: number, gstRate: number) => {
    if (!(typed > 0)) return typed;
    const perUnit = perM ? typed / FT_PER_M : typed;
    return round2(form.buyPriceHasGst ? withoutGst(perUnit, Number.isFinite(gstRate) ? gstRate : DEFAULT_GST_RATE) : perUnit);
  };

  /** Group chip: a hose gets the Global brand (and is counted in feet when new). */
  const pickGroup = (g: string) =>
    setForm((f) => {
      const group = f.group === g ? '' : g;
      const patch: Partial<typeof f> = { group };
      if (group === HOSE_GROUP) {
        if (!f.brand.trim()) patch.brand = HOSE_BRAND;
        if (isNew && f.unit === 'pcs') patch.unit = 'ft';
      } else if (f.group === HOSE_GROUP && f.brand.trim() === HOSE_BRAND) {
        patch.brand = '';
      }
      return { ...f, ...patch };
    });
  const inputStyle = [s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }];

  const save = () => {
    const name = tidyItemName(form.name);
    if (!name) {
      showMessage('Required', 'Please enter the item name.');
      return;
    }
    const numbers = {
      buyUnitQty: parseNumber(form.buyUnitQty),
      gstRate: parseNumber(form.gstRate),
      buyPrice: buyPriceToSave(parseNumber(form.buyPrice), parseNumber(form.gstRate)),
      sellPrice: parseNumber(form.sellPrice),
      minStock: parseNumber(form.minStock),
      openingQty: parseNumber(form.openingQty),
    };
    const badNumber = Object.entries({
      'GST %': form.gstRate,
      'Buying price': form.buyPrice,
      'Selling price': form.sellPrice,
      'Min stock': form.minStock,
      'Opening stock': form.openingQty,
      [`1 ${form.buyUnit || 'buying unit'} =`]: form.buyUnitQty,
    }).find(([, text]) => text.trim() !== '' && !(parseNumber(text) >= 0));
    if (badNumber) {
      showMessage('Check the number', `"${badNumber[0]}" should be a number like 18 or 4.5.`);
      return;
    }
    const openingDate = parseDateInput(form.openingDate);
    if (isNew && !form.isService && numbers.openingQty > 0 && !openingDate) {
      showMessage('Check the date', 'Enter the opening stock date as DD/MM/YYYY.');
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
      buyUnitQty: form.isService || !form.buyUnit.trim() ? undefined : numbers.buyUnitQty,
      hsn: form.hsn,
      gstRate: Number.isFinite(numbers.gstRate) ? numbers.gstRate : DEFAULT_GST_RATE,
      buyPrice: form.isService ? undefined : numbers.buyPrice,
      sellPrice: numbers.sellPrice,
      priceIncludesGst: form.priceIncludesGst,
      rack: form.isService ? '' : form.rack,
      minStock: form.isService ? undefined : numbers.minStock,
    };
    const opening: OpeningStock | null =
      isNew && !form.isService && numbers.openingQty > 0 && openingDate
        ? {
            qty: numbers.openingQty,
            unitCost: numbers.buyPrice > 0 ? numbers.buyPrice : undefined,
            date: openingDate,
          }
        : null;

    const key = itemNameKey(name);
    const twin = allItems.find((other) => other.id !== item?.id && itemNameKey(other.name) === key);
    if (twin) {
      confirmAction(
        'Same name',
        `"${twin.name}" is already in your stock list. Save another item with this name?`,
        'Save anyway',
        () => onSubmit(fields, opening)
      );
      return;
    }
    onSubmit(fields, opening);
  };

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

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[s.modalContent, { backgroundColor: colors.surface }]}>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={[s.modalTitle, { color: colors.text }]}>{isNew ? 'New item' : 'Edit item'}</Text>
            <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
              Only the name is needed. Fill the rest when you have time.
            </Text>

            <Text style={[s.label, { color: colors.textSecondary }]}>Item name *</Text>
            <TextInput
              style={inputStyle}
              placeholder='e.g. Hose 1/2" R2 (2-wire)'
              placeholderTextColor="#999"
              value={form.name}
              onChangeText={(name) => set({ name })}
            />

            <View style={[s.switchRow, { borderColor: colors.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[s.switchText, { color: colors.text }]}>Service (labour / work charge)</Text>
                <Text style={[s.switchSub, { color: colors.textSecondary }]}>Has a price, but no stock is counted</Text>
              </View>
              <Switch
                value={form.isService}
                onValueChange={(isService) => set({ isService })}
                trackColor={{ true: colors.primaryLight, false: colors.border }}
                thumbColor={form.isService ? colors.primary : '#f4f3f4'}
              />
            </View>

            {!form.isService && (
              <>
                <Text style={[s.label, { color: colors.textSecondary }]}>Group</Text>
                <View style={s.chips}>
                  {STOCK_GROUPS.map((g) => chip(g, form.group === g, () => pickGroup(g)))}
                </View>
              </>
            )}

            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Part no.</Text>
                <TextInput style={inputStyle} placeholder="Optional" placeholderTextColor="#999" value={form.partNo} onChangeText={(partNo) => set({ partNo })} />
              </View>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>Size</Text>
                <TextInput style={inputStyle} placeholder='e.g. 1/2"' placeholderTextColor="#999" value={form.size} onChangeText={(size) => set({ size })} />
              </View>
            </View>
            {!form.isService && (
              <>
                <Text style={[s.label, { color: colors.textSecondary }]}>Brand</Text>
                <TextInput
                  style={inputStyle}
                  placeholder={form.group === HOSE_GROUP ? HOSE_BRAND : 'Optional'}
                  placeholderTextColor="#999"
                  value={form.brand}
                  onChangeText={(brand) => set({ brand })}
                />

                <Text style={[s.label, { color: colors.textSecondary }]}>Count and sell in</Text>
                <View style={s.chips}>
                  {STOCK_UNITS.map((u) => (
                    chip(u.label, form.unit === u.id, () => set({ unit: u.id }))
                  ))}
                </View>

                <View style={s.row}>
                  <View style={s.col}>
                    <Text style={[s.label, { color: colors.textSecondary }]}>Buy in rolls/boxes (optional)</Text>
                    <TextInput style={inputStyle} placeholder="e.g. Roll" placeholderTextColor="#999" value={form.buyUnit} onChangeText={(buyUnit) => set({ buyUnit })} />
                  </View>
                  <View style={s.col}>
                    <Text style={[s.label, { color: colors.textSecondary }]}>1 {form.buyUnit.trim() || 'roll'} = ({unit})</Text>
                    <TextInput
                      style={inputStyle}
                      placeholder="e.g. 50"
                      placeholderTextColor="#999"
                      keyboardType="decimal-pad"
                      value={form.buyUnitQty}
                      onChangeText={(buyUnitQty) => set({ buyUnitQty })}
                    />
                  </View>
                </View>
                {form.unit === 'ft' ? (
                  <Text style={[s.hint, { color: colors.textSecondary }]}>
                    Sold in feet: on purchase bills you can also type metres (1 m = 3.28 ft).
                  </Text>
                ) : null}
              </>
            )}

            <View style={s.row}>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>{form.isService ? 'SAC code' : 'HSN code'}</Text>
                <TextInput style={inputStyle} placeholder="Optional" placeholderTextColor="#999" keyboardType="number-pad" value={form.hsn} onChangeText={(hsn) => set({ hsn })} />
              </View>
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>GST %</Text>
                <TextInput style={inputStyle} placeholder="18" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.gstRate} onChangeText={(gstRate) => set({ gstRate })} />
              </View>
            </View>

            <View style={s.row}>
              {!form.isService && (
                <View style={s.col}>
                  <Text style={[s.label, { color: colors.textSecondary }]}>
                    Buying price (per {perM ? 'm' : unit}
                    {form.buyPriceHasGst ? ', with GST' : ''})
                  </Text>
                  <TextInput style={inputStyle} placeholder="₹" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.buyPrice} onChangeText={(buyPrice) => set({ buyPrice })} />
                </View>
              )}
              <View style={s.col}>
                <Text style={[s.label, { color: colors.textSecondary }]}>
                  {form.isService ? 'Charge' : `Selling price (per ${unit})`}
                </Text>
                <TextInput style={inputStyle} placeholder="₹" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.sellPrice} onChangeText={(sellPrice) => set({ sellPrice })} />
              </View>
            </View>
            {!form.isService && (
              <>
                <View style={s.chips}>
                  {form.unit === 'ft' && chip('Buying per ft', !perM, () => set({ buyPricePerM: false }))}
                  {form.unit === 'ft' && chip('per m', perM, () => set({ buyPricePerM: true }))}
                  {chip('Before GST', !form.buyPriceHasGst, () => set({ buyPriceHasGst: false }))}
                  {chip('With GST', form.buyPriceHasGst, () => set({ buyPriceHasGst: true }))}
                </View>
                {(perM || form.buyPriceHasGst) && parseNumber(form.buyPrice) > 0 ? (
                  <Text style={[s.hint, { color: colors.textSecondary }]}>
                    {`Saved as ${formatRupees(buyPriceToSave(parseNumber(form.buyPrice), parseNumber(form.gstRate)))} per ${unit} before GST.`}
                  </Text>
                ) : null}
              </>
            )}
            <View style={[s.switchRow, { borderColor: colors.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[s.switchText, { color: colors.text }]}>MRP item: selling price always includes GST</Text>
                <Text style={[s.switchSub, { color: colors.textSecondary }]}>
                  Off: the same price, with GST inside or extra, as each customer is billed
                </Text>
              </View>
              <Switch
                value={form.priceIncludesGst}
                onValueChange={(priceIncludesGst) => set({ priceIncludesGst })}
                trackColor={{ true: colors.primaryLight, false: colors.border }}
                thumbColor={form.priceIncludesGst ? colors.primary : '#f4f3f4'}
              />
            </View>

            {!form.isService && (
              <View style={s.row}>
                <View style={s.col}>
                  <Text style={[s.label, { color: colors.textSecondary }]}>Rack / shelf</Text>
                  <TextInput style={inputStyle} placeholder="e.g. H1" placeholderTextColor="#999" autoCapitalize="characters" value={form.rack} onChangeText={(rack) => set({ rack })} />
                </View>
                <View style={s.col}>
                  <Text style={[s.label, { color: colors.textSecondary }]}>Min stock ({unit})</Text>
                  <TextInput style={inputStyle} placeholder="Alert below" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.minStock} onChangeText={(minStock) => set({ minStock })} />
                </View>
              </View>
            )}

            {isNew && !form.isService && (
              <>
                <View style={s.row}>
                  <View style={s.col}>
                    <Text style={[s.label, { color: colors.textSecondary }]}>Opening stock ({unit})</Text>
                    <TextInput style={inputStyle} placeholder="Today's count" placeholderTextColor="#999" keyboardType="decimal-pad" value={form.openingQty} onChangeText={(openingQty) => set({ openingQty })} />
                  </View>
                  <View style={s.col}>
                    <Text style={[s.label, { color: colors.textSecondary }]}>Counted on</Text>
                    <TextInput
                      style={inputStyle}
                      placeholder="DD/MM/YYYY"
                      placeholderTextColor="#999"
                      keyboardType="number-pad"
                      value={form.openingDate}
                      onChangeText={(text) => set({ openingDate: formatDateInputAsTyping(text) })}
                    />
                  </View>
                </View>
                <Text style={[s.hint, { color: colors.textSecondary }]}>
                  {"Leave empty if you don't know yet: use Adjust on the item later."}
                </Text>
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
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
