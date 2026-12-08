import { Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { formatStock, formatRupees, sellUnitLabel, stockStatus, suggestStockItems, unitShort, type StockItem } from '../../utils/stock';

interface Props {
  items: StockItem[];
  /** What is typed in the item box */
  typed: string;
  /** Hide when the typed text is already the picked item */
  pickedId?: string;
  onPick: (item: StockItem) => void;
  /** Price shown: selling (invoices, counter sale) or buying (vendor bills) */
  priceKind?: 'sell' | 'buy';
}

/** Stock items matching the item box, with what is left and the price. Tap one to pick it. */
export function StockItemSuggestions({ items, typed, pickedId, onPick, priceKind = 'sell' }: Props) {
  const { colors } = useTheme();
  const picked = pickedId ? items.find((i) => i.id === pickedId) : undefined;
  if (picked && picked.name === typed.trim()) return null;
  const matches = suggestStockItems(items, typed);
  if (!matches.length) return null;
  return (
    <View
      style={{
        borderWidth: 1.5,
        borderColor: colors.primary,
        borderRadius: 10,
        backgroundColor: colors.surface,
        overflow: 'hidden',
        marginTop: -6,
        marginBottom: 10,
      }}
    >
      {matches.map((item, index) => {
        const status = stockStatus(item);
        const price = priceKind === 'buy' ? item.buyPrice : item.sellPrice;
        return (
          <TouchableOpacity
            key={item.id}
            onPress={() => onPick(item)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 9,
              borderTopWidth: index ? 1 : 0,
              borderTopColor: colors.border,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: colors.text }} numberOfLines={1}>
                {item.name}
              </Text>
              <Text
                style={{
                  fontSize: 11.5,
                  marginTop: 1,
                  color: item.isService
                    ? colors.textSecondary
                    : status === 'ok' || status === 'low'
                      ? colors.secondary
                      : colors.danger,
                }}
              >
                {item.isService ? 'Service' : `In stock ${formatStock(item.stock, item)}`}
              </Text>
            </View>
            {price ? (
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: colors.text }}>
                {formatRupees(price)}/{priceKind === 'buy' ? unitShort(item.unit) : sellUnitLabel(item)}
              </Text>
            ) : null}
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
