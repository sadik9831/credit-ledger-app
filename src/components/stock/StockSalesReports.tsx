import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { collection, doc, getDoc, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { formatDate, getTransactionTimestamp } from '../../utils/dateFilters';
import { formatRupees, formatStock, round2, type StockItem, type StockMove } from '../../utils/stock';
import {
  counterSalesByDay,
  deadStock,
  firstSaleMonth,
  invoicePricing,
  invoicesNeedingGst,
  monthLabel,
  monthRange,
  periodRange,
  needsNetPrice,
  profitReport,
  saleNetPrice,
  type CounterPeriod,
  type CounterSaleRecord,
  type InvoiceGst,
} from '../../utils/stockReports';
import { COUNTER_SALES, saveNetPrices } from '../../utils/stockWrites';
import { useNow } from '../../hooks/useNow';
import { reportStyles } from './reportStyles';

interface TabProps {
  items: StockItem[];
  moves: StockMove[];
  onOpenItem: (itemId: string) => void;
}

/** Sales minus buying cost, for a month, by item. */
export function ProfitTab({ items, moves, onOpenItem }: TabProps) {
  const { colors } = useTheme();
  const thisMonth = monthRange(useNow()).from;
  const [monthMs, setMonthMs] = useState(thisMonth);
  // Older invoices (app and website): how they were priced (GST inside? discount?), read once
  // each; the worked-out price is then saved on their lines
  const [invoiceGst, setInvoiceGst] = useState<Map<string, InvoiceGst & { read: boolean }>>(() => new Map());
  const neededKey = invoicesNeedingGst(moves)
    .filter((key) => !invoiceGst.has(key))
    .join(',');

  useEffect(() => {
    if (!neededKey) return;
    let cancelled = false;
    Promise.all(
      neededKey.split(',').map(async (key): Promise<[string, InvoiceGst & { read: boolean }]> => {
        const [collectionName, id] = key.split('/');
        try {
          const snap = await getDoc(doc(db, collectionName, id));
          return [key, { ...invoicePricing(collectionName, snap.data() as any), read: !!snap.exists() }];
        } catch {
          // Deleted invoice (or no internet): its lines are shown as they are, nothing saved
          return [key, { includesGst: false, rate: 0, factor: 1, read: false }];
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      setInvoiceGst((prev) => {
        const next = new Map(prev);
        pairs.forEach(([key, info]) => next.set(key, info));
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [neededKey]);

  // Save the worked-out price on those lines, so each invoice is read only once
  useEffect(() => {
    const itemsById = new Map(items.map((i) => [i.id, i]));
    const updates = moves.filter(needsNetPrice).flatMap((m) => {
      const info = invoiceGst.get(`${m.refCollection}/${m.refId}`);
      return info?.read ? [{ id: m.id, netPrice: saleNetPrice(m, itemsById.get(m.itemId), info) }] : [];
    });
    if (updates.length) saveNetPrices(updates);
  }, [moves, items, invoiceGst]);

  const { from, to } = monthRange(monthMs);
  const report = useMemo(() => profitReport(items, moves, from, to, invoiceGst), [items, moves, from, to, invoiceGst]);
  const firstMonth = useMemo(() => firstSaleMonth(moves), [moves]);
  const canGoBack = !!firstMonth && monthMs > firstMonth;
  const canGoOn = monthMs < thisMonth;
  const withCost = round2(report.sales - report.salesNoCost);
  const margin = withCost > 0 ? Math.round((report.profit / withCost) * 100) : 0;

  const card = (label: string, value: string, color: string) => (
    <View style={[styles.cardSmall, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.cardLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[styles.cardFigure, { color }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </View>
  );

  return (
    <View>
      <View style={styles.monthRow}>
        <TouchableOpacity
          onPress={() => setMonthMs(monthRange(from - 1).from)}
          disabled={!canGoBack}
          style={[styles.monthArrow, { borderColor: colors.border, opacity: canGoBack ? 1 : 0.3 }]}
          accessibilityLabel="Month before"
        >
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700' }}>‹</Text>
        </TouchableOpacity>
        <Text style={[styles.monthText, { color: colors.text }]}>{monthLabel(monthMs)}</Text>
        <TouchableOpacity
          onPress={() => setMonthMs(to)}
          disabled={!canGoOn}
          style={[styles.monthArrow, { borderColor: colors.border, opacity: canGoOn ? 1 : 0.3 }]}
          accessibilityLabel="Month after"
        >
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700' }}>›</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.cards}>
        {card('Sales (before GST)', formatRupees(Math.round(report.sales)), colors.text)}
        {card('Buying cost', formatRupees(Math.round(report.cost)), colors.text)}
        {card(margin ? `Profit · ${margin}%` : 'Profit', formatRupees(Math.round(report.profit)), report.profit >= 0 ? colors.secondary : colors.danger)}
      </View>

      {report.itemsNoCost > 0 && (
        <View style={[styles.note, { backgroundColor: colors.cardWarning }]}>
          <Text style={{ color: colors.text, fontSize: 12, lineHeight: 17 }}>
            ⚠️ {report.itemsNoCost} item{report.itemsNoCost === 1 ? '' : 's'} sold with no buying price ({formatRupees(Math.round(report.salesNoCost))} of sales):
            {' '}not in the profit. Open the item → ✏️ Edit → Buying price.
          </Text>
        </View>
      )}

      {report.rows.length === 0 ? (
        <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 24 }}>No stock items sold in {monthLabel(monthMs)}.</Text>
      ) : (
        <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 12 }]}>
          {report.rows.map((row, index) => (
            <TouchableOpacity
              key={row.item.id}
              onPress={() => onOpenItem(row.item.id)}
              style={[styles.row, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
                  {row.item.name}
                </Text>
                <Text style={[styles.small, { color: colors.textSecondary }]}>
                  Sold {formatStock(row.qty, row.item)} · {formatRupees(Math.round(row.sales))}
                </Text>
              </View>
              {row.cost > 0 || row.salesNoCost === 0 ? (
                <Text style={[styles.money, { color: row.profit >= 0 ? colors.secondary : colors.danger }]}>
                  {row.profit < 0 ? '−' : ''}
                  {formatRupees(Math.round(Math.abs(row.profit)))}
                </Text>
              ) : (
                <Text style={[styles.small, { color: colors.accent, textAlign: 'right' }]}>no buying{'\n'}price</Text>
              )}
            </TouchableOpacity>
          ))}
        </View>
      )}
      <Text style={[styles.small, { color: colors.textSecondary, marginTop: 10 }]}>
        Items from stock sold on invoices (app and website) and counter sales, before GST, minus their average buying price
        when sold. Labour and other services are not counted.
      </Text>
    </View>
  );
}

const DEAD_DAYS = [30, 60, 90];

/** Items in stock that have not sold for a while, and the money stuck in them. */
export function DeadStockTab({ items, moves, onOpenItem }: TabProps) {
  const { colors } = useTheme();
  const [days, setDays] = useState(90);
  const nowMs = useNow();
  const report = useMemo(() => deadStock(items, moves, days, nowMs), [items, moves, days, nowMs]);
  const tooNew = report.rows.length === 0 && !!report.firstLineMs && report.firstLineMs > report.cutoffMs;

  return (
    <View>
      <View style={styles.chips}>
        {DEAD_DAYS.map((d) => {
          const active = d === days;
          return (
            <TouchableOpacity
              key={d}
              onPress={() => setDays(d)}
              style={[styles.chip, active ? { backgroundColor: colors.primary, borderColor: colors.primary } : { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <Text style={[styles.chipText, { color: active ? '#fff' : colors.text }]}>Not sold {d} days</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.small, { color: colors.textSecondary }]}>Money stuck in items not sold for {days} days</Text>
        <Text style={[styles.bigFigure, { color: report.value ? colors.accent : colors.text }]}>{formatRupees(Math.round(report.value))}</Text>
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          {report.rows.length} item{report.rows.length === 1 ? '' : 's'} · at buying cost
        </Text>
      </View>

      {report.rows.length === 0 ? (
        <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 20, lineHeight: 19 }}>
          {tooNew
            ? `Your stock lines start on ${formatDate(report.firstLineMs)}. Items not sold for ${days} days show here from ${formatDate(
                report.firstLineMs + days * 86400000
              )}.`
            : `Nothing stuck: everything in stock was sold in the last ${days} days. 👍`}
        </Text>
      ) : (
        <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 12 }]}>
          {report.rows.map((row, index) => (
            <TouchableOpacity
              key={row.item.id}
              onPress={() => onOpenItem(row.item.id)}
              style={[styles.row, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
                  {row.item.name}
                </Text>
                <Text style={[styles.small, { color: colors.textSecondary }]}>
                  {formatStock(row.item.stock, row.item)} · {row.lastOutMs ? `last sold ${formatDate(row.lastOutMs)}` : 'not sold yet'}
                </Text>
              </View>
              <Text style={[styles.money, { color: colors.text }]}>{row.value ? formatRupees(Math.round(row.value)) : '—'}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      <Text style={[styles.small, { color: colors.textSecondary, marginTop: 10 }]}>
        Think about a lower price, returning it to the vendor, or not buying more of these.
      </Text>
    </View>
  );
}

const PERIODS: [CounterPeriod, string][] = [
  ['today', 'Today'],
  ['week', 'This week'],
  ['month', 'This month'],
  ['lastMonth', 'Last month'],
];

const timeText = (raw: any) => {
  const ms = getTransactionTimestamp(raw);
  return ms ? new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
};
const dayText = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** Counter sales (cash / UPI, no bill) by day. */
export function CounterSalesTab({ userId }: { userId: string }) {
  const { colors } = useTheme();
  const [sales, setSales] = useState<CounterSaleRecord[] | null>(null);
  const [period, setPeriod] = useState<CounterPeriod>('today');
  const nowMs = useNow();
  const [openDay, setOpenDay] = useState<number | null>(null);

  useEffect(() => {
    const q = query(collection(db, COUNTER_SALES), where('userId', '==', userId));
    return onSnapshot(q, (snap) => setSales(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as CounterSaleRecord)));
  }, [userId]);

  const { from, to } = periodRange(period, nowMs);
  const report = counterSalesByDay(sales ?? [], from, to);

  return (
    <View>
      <View style={styles.chips}>
        {PERIODS.map(([id, label]) => {
          const active = id === period;
          return (
            <TouchableOpacity
              key={id}
              onPress={() => {
                setPeriod(id);
                setOpenDay(null);
              }}
              style={[styles.chip, active ? { backgroundColor: colors.primary, borderColor: colors.primary } : { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <Text style={[styles.chipText, { color: active ? '#fff' : colors.text }]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          {report.count} counter sale{report.count === 1 ? '' : 's'}
        </Text>
        <Text style={[styles.bigFigure, { color: colors.text }]}>{formatRupees(report.total)}</Text>
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          💵 Cash {formatRupees(report.cash)} · 📲 UPI {formatRupees(report.upi)}
        </Text>
      </View>

      {sales === null ? (
        <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 20 }}>Loading…</Text>
      ) : report.days.length === 0 ? (
        <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 20 }}>No counter sales in this period.</Text>
      ) : (
        <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 12 }]}>
          {report.days.map((day, index) => {
            const isOpen = openDay === day.dayMs;
            return (
              <View key={day.dayMs} style={index > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : undefined}>
                <TouchableOpacity style={styles.row} onPress={() => setOpenDay(isOpen ? null : day.dayMs)} accessibilityState={{ expanded: isOpen }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.name, { color: colors.text }]}>
                      {isOpen ? '▾' : '▸'} {dayText(day.dayMs)}
                    </Text>
                    <Text style={[styles.small, { color: colors.textSecondary }]}>
                      {day.sales.length} sale{day.sales.length === 1 ? '' : 's'} · Cash {formatRupees(day.cash)} · UPI {formatRupees(day.upi)}
                    </Text>
                  </View>
                  <Text style={[styles.money, { color: colors.text }]}>{formatRupees(day.total)}</Text>
                </TouchableOpacity>
                {isOpen &&
                  day.sales.map((sale) => (
                    <View key={sale.id} style={[styles.subRow, { borderTopColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.subName, { color: colors.text }]} numberOfLines={2}>
                          {(sale.items || []).map((i) => i.name).filter(Boolean).join(', ') || 'Counter sale'}
                        </Text>
                        <Text style={[styles.small, { color: colors.textSecondary }]}>
                          {timeText(sale.date)} · {sale.paidBy === 'upi' ? 'UPI' : 'Cash'}
                        </Text>
                      </View>
                      <Text style={[styles.subMoney, { color: colors.text }]}>{formatRupees(sale.total)}</Text>
                    </View>
                  ))}
              </View>
            );
          })}
        </View>
      )}
      <Text style={[styles.small, { color: colors.textSecondary, marginTop: 10 }]}>
        Prices include GST. To delete a sale: Stock → 🧾 Counter sale (today&apos;s sales are listed there).
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  ...reportStyles,
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  monthArrow: { width: 40, height: 36, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  monthText: { fontSize: 16, fontWeight: '800' },
});
