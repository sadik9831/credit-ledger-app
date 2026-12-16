import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { formatDateForFileName } from '../../utils/dateFilters';
import { exportExcel } from '../../utils/pdfExport';
import { openWhatsAppText } from '../../utils/reminders';
import { showMessage } from '../../utils/dialogs';
import {
  STOCK_MOVES,
  formatRupees,
  formatStock,
  itemCost,
  parseNumber,
  stockStatus,
  unitShort,
  type StockItem,
  type StockMove,
} from '../../utils/stock';
import { itemsToOrder, orderMessage, orderUnit, stockValueByGroup, suggestedOrderCount } from '../../utils/stockReports';
import { CounterSalesTab, DeadStockTab, ProfitTab } from './StockSalesReports';
import { reportStyles } from './reportStyles';

type Tab = 'order' | 'profit' | 'dead' | 'value' | 'counter';

const TABS: [Tab, string][] = [
  ['order', '🛒 Order list'],
  ['profit', '💰 Profit'],
  ['dead', '🐢 Dead stock'],
  ['value', '📦 Value'],
  ['counter', '🧾 Counter sales'],
];

interface Props {
  userId: string;
  items: StockItem[];
  onBack: () => void;
  onOpenItem: (itemId: string) => void;
  /** Opens the stock check for these items */
  onCount: (title: string, itemIds: string[]) => void;
}

/** Stock reports: what to order, profit, dead stock, stock value and counter sales. */
export function StockReportsView({ userId, items, onBack, onOpenItem, onCount }: Props) {
  const { colors } = useTheme();
  const [tab, setTab] = useState<Tab>('order');
  const [moves, setMoves] = useState<StockMove[] | null>(null);

  // Every stock line (profit and dead stock). The stock sync listens to the same lines, so they are not read twice.
  useEffect(() => {
    const q = query(collection(db, STOCK_MOVES), where('userId', '==', userId));
    return onSnapshot(q, (snap) => setMoves(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as StockMove)));
  }, [userId]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={[styles.header, { backgroundColor: colors.primary }]}>
        <TouchableOpacity onPress={onBack} style={styles.backButton}>
          <Text style={styles.backArrow}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>📊 Stock reports</Text>
      </View>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
          {TABS.map(([id, label]) => {
            const active = tab === id;
            return (
              <TouchableOpacity
                key={id}
                onPress={() => setTab(id)}
                style={[
                  styles.tab,
                  active ? { backgroundColor: colors.primary, borderColor: colors.primary } : { backgroundColor: colors.card, borderColor: colors.border },
                ]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.tabText, { color: active ? '#fff' : colors.text }]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {tab === 'order' && <OrderTab items={items} onOpenItem={onOpenItem} onCount={onCount} />}
        {tab === 'value' && <ValueTab items={items} onOpenItem={onOpenItem} />}
        {tab === 'counter' && <CounterSalesTab userId={userId} />}
        {(tab === 'profit' || tab === 'dead') &&
          (moves === null ? (
            <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 30 }}>Loading…</Text>
          ) : tab === 'profit' ? (
            <ProfitTab items={items} moves={moves} onOpenItem={onOpenItem} />
          ) : (
            <DeadStockTab items={items} moves={moves} onOpenItem={onOpenItem} />
          ))}
      </ScrollView>
    </View>
  );
}

/** Items below their minimum: how much to order, sent to a vendor on WhatsApp. */
function OrderTab({ items, onOpenItem, onCount }: Pick<Props, 'items' | 'onOpenItem' | 'onCount'>) {
  const { colors } = useTheme();
  // Typed order counts (empty = the suggestion) and the items left out of the message
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [leftOut, setLeftOut] = useState<string[]>([]);

  const toOrder = itemsToOrder(items);
  const belowZero = items.filter((i) => !i.isService && stockStatus(i) === 'check');
  const noMinimum = items.filter((i) => !i.isService && !(Number(i.minStock) > 0)).length;
  const countOf = (item: StockItem) => {
    const text = (typed[item.id] ?? '').trim();
    if (!text) return suggestedOrderCount(item);
    const n = parseNumber(text);
    return n > 0 ? n : 0;
  };
  const lines = toOrder.filter((i) => !leftOut.includes(i.id)).map((item) => ({ item, count: countOf(item) })).filter((l) => l.count > 0);
  const message = orderMessage(lines);

  const send = () => {
    if (!lines.length) {
      showMessage('Nothing to send', 'Tick the items to order.');
      return;
    }
    openWhatsAppText(message);
  };

  return (
    <View>
      <Text style={[styles.lead, { color: colors.textSecondary }]}>
        Items below the minimum you set. The amount to order fills up to twice the minimum; change it if you like.
      </Text>

      {toOrder.length === 0 ? (
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, alignItems: 'center' }]}>
          <Text style={{ fontSize: 15, fontWeight: '800', color: colors.text }}>Nothing to order 👍</Text>
          <Text style={[styles.small, { color: colors.textSecondary, textAlign: 'center', marginTop: 4 }]}>
            Nothing is below its minimum.
          </Text>
        </View>
      ) : (
        <>
          <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {toOrder.map((item, index) => {
              const on = !leftOut.includes(item.id);
              const unit = orderUnit(item);
              return (
                <View key={item.id} style={[styles.row, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}>
                  <TouchableOpacity
                    onPress={() => setLeftOut((prev) => (on ? [...prev, item.id] : prev.filter((id) => id !== item.id)))}
                    style={[
                      styles.tick,
                      on ? { backgroundColor: colors.primary, borderColor: colors.primary } : { backgroundColor: colors.surface, borderColor: colors.textSecondary },
                    ]}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={`Order ${item.name}`}
                  >
                    {on ? <Text style={styles.tickMark}>✓</Text> : null}
                  </TouchableOpacity>
                  <TouchableOpacity style={{ flex: 1 }} onPress={() => onOpenItem(item.id)}>
                    <Text style={[styles.name, { color: on ? colors.text : colors.textSecondary }]} numberOfLines={2}>
                      {item.name}
                    </Text>
                    <Text style={[styles.small, { color: colors.textSecondary }]}>
                      Has <Text style={{ color: colors.danger, fontWeight: '700' }}>{formatStock(item.stock, item)}</Text> · min{' '}
                      {formatStock(item.minStock, item)}
                    </Text>
                  </TouchableOpacity>
                  <View style={{ alignItems: 'flex-end' }}>
                    <TextInput
                      style={[styles.qtyInput, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }]}
                      keyboardType="decimal-pad"
                      value={typed[item.id] ?? String(suggestedOrderCount(item))}
                      onChangeText={(value) => setTyped((t) => ({ ...t, [item.id]: value }))}
                      editable={on}
                      accessibilityLabel={`How many ${item.name} to order`}
                    />
                    <Text style={[styles.small, { color: colors.textSecondary }]}>
                      {unit.label}
                      {unit.packSize ? ` of ${unit.packSize}` : ''}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>

          <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>MESSAGE</Text>
          <View style={[styles.bubble, { backgroundColor: colors.primarySoft }]}>
            <Text style={{ color: colors.text, fontSize: 13, lineHeight: 19 }} selectable>
              {lines.length ? message : 'Tick the items to order.'}
            </Text>
          </View>
          <TouchableOpacity style={[styles.bigButton, { backgroundColor: '#1A9E50', opacity: lines.length ? 1 : 0.5 }]} onPress={send}>
            <Text style={styles.bigButtonText}>💬 Send on WhatsApp ({lines.length})</Text>
          </TouchableOpacity>
          <Text style={[styles.small, { color: colors.textSecondary, textAlign: 'center', marginTop: 6 }]}>
            WhatsApp opens with the list typed in; pick your vendor&apos;s chat.
          </Text>
        </>
      )}

      {belowZero.length > 0 && (
        <>
          <Text style={[styles.sectionTitle, { color: colors.danger }]}>BELOW ZERO — COUNT THESE FIRST</Text>
          <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.dangerBorder }]}>
            {belowZero.map((item, index) => (
              <TouchableOpacity
                key={item.id}
                onPress={() => onOpenItem(item.id)}
                style={[styles.row, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
              >
                <Text style={[styles.name, { color: colors.text, flex: 1 }]} numberOfLines={2}>
                  {item.name}
                </Text>
                <Text style={{ color: colors.danger, fontWeight: '800' }}>{formatStock(item.stock, item)}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={[styles.small, { color: colors.textSecondary, marginTop: 6 }]}>
            Something was sold before its stock was entered. Count them and the app puts them right.
          </Text>
          <TouchableOpacity
            style={[styles.bigButton, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
            onPress={() => onCount('Below zero', belowZero.map((i) => i.id))}
          >
            <Text style={[styles.bigButtonText, { color: colors.primary }]}>🔢 Count these now</Text>
          </TouchableOpacity>
        </>
      )}

      {noMinimum > 0 && (
        <Text style={[styles.small, { color: colors.textSecondary, marginTop: 14 }]}>
          {noMinimum} item{noMinimum === 1 ? ' has' : 's have'} no minimum set, so {noMinimum === 1 ? 'it never shows' : 'they never show'} here.
          To set one: open the item → ✏️ Edit → More details → Low stock alert.
        </Text>
      )}
    </View>
  );
}

/** What the stock is worth at buying cost, by group; downloadable as Excel. */
function ValueTab({ items, onOpenItem }: Pick<Props, 'items' | 'onOpenItem'>) {
  const { colors } = useTheme();
  const [open, setOpen] = useState<string | null>(null);
  const report = stockValueByGroup(items);

  const download = () => {
    const rows: (string | number)[][] = [];
    report.groups.forEach((g) =>
      g.items.forEach(({ item, value }) => {
        const cost = itemCost(item);
        rows.push([item.name, g.group, item.rack || '', formatStock(item.stock, item), cost ? `${cost} / ${unitShort(item.unit)}` : '', value]);
      })
    );
    rows.push(['Total', '', '', '', '', report.value]);
    exportExcel(`Stock_Value_${formatDateForFileName()}`, ['Item', 'Group', 'Rack', 'Stock', 'Buying cost', 'Value (₹)'], rows, 'Stock value');
  };

  return (
    <View>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.small, { color: colors.textSecondary }]}>Stock value at buying cost</Text>
        <Text style={[styles.bigFigure, { color: colors.text }]}>{formatRupees(Math.round(report.value))}</Text>
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          Average buying price of each item × what is in stock. Items below zero count as 0.
        </Text>
      </View>

      <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 12 }]}>
        {report.groups.map((g, index) => {
          const isOpen = open === g.group;
          const counted = g.items.filter((r) => (Number(r.item.stock) || 0) > 0).length;
          return (
            <View key={g.group} style={index > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : undefined}>
              <TouchableOpacity style={styles.row} onPress={() => setOpen(isOpen ? null : g.group)} accessibilityState={{ expanded: isOpen }}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.name, { color: colors.text }]}>
                    {isOpen ? '▾' : '▸'} {g.group}
                  </Text>
                  <Text style={[styles.small, { color: colors.textSecondary }]}>
                    {g.items.length} item{g.items.length === 1 ? '' : 's'}
                    {counted < g.items.length ? ` · ${counted} in stock` : ''}
                  </Text>
                </View>
                <Text style={[styles.money, { color: colors.text }]}>{formatRupees(Math.round(g.value))}</Text>
              </TouchableOpacity>
              {isOpen &&
                g.items.map(({ item, value }) => (
                  <TouchableOpacity
                    key={item.id}
                    onPress={() => onOpenItem(item.id)}
                    style={[styles.subRow, { borderTopColor: colors.border, backgroundColor: colors.surfaceSecondary }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.subName, { color: colors.text }]} numberOfLines={2}>
                        {item.name}
                      </Text>
                      <Text style={[styles.small, { color: colors.textSecondary }]}>{formatStock(item.stock, item)}</Text>
                    </View>
                    <Text style={[styles.subMoney, { color: value > 0 ? colors.text : colors.textSecondary }]}>
                      {value > 0 ? formatRupees(Math.round(value)) : '—'}
                    </Text>
                  </TouchableOpacity>
                ))}
            </View>
          );
        })}
      </View>

      {report.noCost.length > 0 && (
        <Text style={[styles.small, { color: colors.accent, marginTop: 10 }]}>
          ⚠️ {report.noCost.length} item{report.noCost.length === 1 ? '' : 's'} in stock {report.noCost.length === 1 ? 'has' : 'have'} no buying price, so{' '}
          {report.noCost.length === 1 ? 'it is' : 'they are'} not in the value: {report.noCost.slice(0, 4).map((i) => i.name).join(', ')}
          {report.noCost.length > 4 ? ` and ${report.noCost.length - 4} more` : ''}.
        </Text>
      )}

      <TouchableOpacity style={[styles.bigButton, { backgroundColor: colors.primary }]} onPress={download}>
        <Text style={styles.bigButtonText}>📥 Download as Excel</Text>
      </TouchableOpacity>
    </View>
  );
}


const styles = StyleSheet.create({
  ...reportStyles,
  header: { padding: 16, paddingTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  backButton: { paddingHorizontal: 8, paddingVertical: 4 },
  backArrow: { fontSize: 18, color: '#fff', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: 'bold', color: '#fff', flex: 1 },
  tabs: { gap: 6, paddingHorizontal: 16, paddingVertical: 12 },
  tab: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 18, borderWidth: 1 },
  tabText: { fontSize: 13, fontWeight: '700' },
  tick: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  tickMark: { color: '#fff', fontWeight: '900', fontSize: 15, lineHeight: 18 },
  qtyInput: { width: 64, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, textAlign: 'right', fontSize: 15 },
  bubble: { borderRadius: 12, borderBottomLeftRadius: 4, padding: 12 },
});
