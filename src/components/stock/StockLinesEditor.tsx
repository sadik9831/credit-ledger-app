import { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import {
  defaultBuyChoice,
  formatQty,
  formatStock,
  formatRupees,
  lineFigures,
  parseNumber,
  round2,
  saleUnitChoices,
  sellPack,
  sellPriceFor,
  suggestStockItems,
  unitChoiceLabel,
  unitChoices,
  type EditableStockLine,
  type StockItem,
} from '../../utils/stock';
import { StockItemSuggestions } from './StockItemSuggestions';

interface Props {
  /** Stock items that can be picked */
  items: StockItem[];
  lines: EditableStockLine[];
  onChange: (lines: EditableStockLine[]) => void;
  /** purchase: buying price, stock goes up · sale: selling price (with GST), stock goes down */
  mode: 'purchase' | 'sale';
  /** Purchase: the rates are typed with GST included, at this GST % */
  ratesIncludeGst?: boolean;
  gstRate?: number;
}

let lineCounter = 0;

/** Item lines picked from stock: quantity (in the item's unit or its buying unit) and price. */
export function StockLinesEditor({ items, lines, onChange, mode, ratesIncludeGst = false, gstRate = 18 }: Props) {
  const { colors } = useTheme();
  const [search, setSearch] = useState('');
  const byId = new Map(items.map((i) => [i.id, i]));
  const pickable = mode === 'purchase' ? items.filter((i) => !i.isService) : items;

  const update = (key: string, patch: Partial<EditableStockLine>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  // Units a line can be typed in: purchases also in metres / rolls, sales in the item's unit or its pack
  const choicesFor = (item?: StockItem) => (mode === 'purchase' ? unitChoices(item) : saleUnitChoices(item));

  const add = (item: StockItem) => {
    // A purchase starts in the unit it is usually bought in (hoses: metres), at the last buying price;
    // a sale in the unit it is sold in (oil: by the can), at its selling price
    const unitChoice = mode === 'purchase' ? defaultBuyChoice(item) : sellPack(item) ? 'buy' : '';
    const factor = unitChoices(item).find((c) => c.id === unitChoice)?.factor ?? 1;
    const gstFactor = mode === 'purchase' && ratesIncludeGst ? 1 + gstRate / 100 : 1;
    const price = mode === 'purchase' ? round2((Number(item.buyPrice) || 0) * factor * gstFactor) : sellPriceFor(item, true);
    lineCounter += 1;
    onChange([
      ...lines,
      { key: `l${Date.now()}-${lineCounter}`, itemId: item.id, qty: '1', rate: price ? String(price) : '', unitChoice },
    ]);
    setSearch('');
  };

  /** Another unit for a line: the price follows (₹36.58 per ft → ₹120 per m). */
  const changeUnit = (line: EditableStockLine, item: StockItem | undefined, unitChoice: string) => {
    const choices = choicesFor(item);
    const from = choices.find((c) => c.id === (line.unitChoice || ''))?.factor ?? 1;
    const to = choices.find((c) => c.id === unitChoice)?.factor ?? 1;
    const rate = parseNumber(line.rate);
    update(line.key, { unitChoice, ...(rate > 0 ? { rate: String(round2((rate * to) / from)) } : {}) });
  };

  const inputStyle = {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    backgroundColor: colors.inputBg,
    borderColor: colors.border,
    color: colors.text,
  } as const;

  return (
    <View>
      {lines.map((line) => {
        const item = byId.get(line.itemId);
        const choices = choicesFor(item);
        const choice = choices.find((c) => c.id === (line.unitChoice || '')) ?? choices[0];
        const shownUnit = choice.label;
        const figures = lineFigures(line, item);
        const left = Number(item?.stock) || 0;
        const short = mode === 'sale' && item && !item.isService && figures.qty > left;
        return (
          <View
            key={line.key}
            style={{ borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 10, padding: 10, marginBottom: 8 }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>{item ? item.name : 'Item deleted'}</Text>
                {item && !item.isService ? (
                  <Text style={{ fontSize: 11.5, color: short ? colors.danger : colors.textSecondary, marginTop: 1 }}>
                    In stock {formatStock(left, item)}
                    {short ? ' · less than this sale (it will show CHECK)' : ''}
                  </Text>
                ) : item ? (
                  <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 1 }}>Service</Text>
                ) : null}
              </View>
              <TouchableOpacity onPress={() => onChange(lines.filter((l) => l.key !== line.key))} accessibilityLabel="Remove item">
                <Text style={{ color: colors.danger, fontWeight: '800', fontSize: 15, paddingHorizontal: 4 }}>✕</Text>
              </TouchableOpacity>
            </View>

            {choices.length > 1 && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {choices.map((c) => {
                  const active = c.id === choice.id;
                  return (
                    <TouchableOpacity
                      key={c.id || 'own'}
                      onPress={() => changeUnit(line, item, c.id)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 14,
                        borderWidth: 1,
                        backgroundColor: active ? colors.primary : colors.surface,
                        borderColor: active ? colors.primary : colors.border,
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#fff' : colors.text }}>
                        {unitChoiceLabel(c, item)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 3 }}>Qty ({shownUnit})</Text>
                <TextInput
                  style={inputStyle}
                  keyboardType="decimal-pad"
                  value={line.qty}
                  onChangeText={(qty) => update(line.key, { qty })}
                  placeholder="0"
                  placeholderTextColor="#999"
                />
              </View>
              <View style={{ flex: 1.3 }}>
                <Text style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 3 }}>
                  {mode === 'purchase' ? 'Buying' : 'Price'} ₹ per {shownUnit}
                  {mode === 'purchase' ? (ratesIncludeGst ? ' (with GST)' : ' (no GST)') : ''}
                </Text>
                <TextInput
                  style={inputStyle}
                  keyboardType="decimal-pad"
                  value={line.rate}
                  onChangeText={(rate) => update(line.key, { rate })}
                  placeholder="₹"
                  placeholderTextColor="#999"
                />
              </View>
              <View style={{ flex: 1, alignItems: 'flex-end', paddingBottom: 9 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: colors.text }}>{formatRupees(figures.total)}</Text>
                {choice.factor !== 1 && figures.qty ? (
                  <Text style={{ fontSize: 10.5, color: colors.textSecondary }}>= {formatQty(figures.qty, item?.unit)}</Text>
                ) : null}
              </View>
            </View>
          </View>
        );
      })}

      <TextInput
        style={[inputStyle, { borderStyle: 'dashed', borderColor: colors.primary, marginBottom: 10 }]}
        placeholder={`＋ Add item from stock: type its name…`}
        placeholderTextColor={colors.primary}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
      />
      <StockItemSuggestions items={pickable} typed={search} onPick={add} priceKind={mode === 'purchase' ? 'buy' : 'sell'} />
      {search.trim() && suggestStockItems(pickable, search).length === 0 ? (
        <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: -4, marginBottom: 8 }}>
          Not in your stock list. Add it in Stock first (+ Add).
        </Text>
      ) : null}
    </View>
  );
}
