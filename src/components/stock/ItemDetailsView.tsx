import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { formatDate } from '../../utils/dateFilters';
import {
  MOVE_LABELS,
  SALE_PACKS,
  STOCK_MOVES,
  countPackOf,
  formatStock,
  formatRupees,
  isBillLine,
  itemCost,
  isLubricantGroup,
  isWholePacks,
  movesWithBalance,
  pricePerPack,
  stockStatus,
  unitShort,
  packOf,
  packSizeText,
  sellPack,
  sellUnitLabel,
  type StockItem,
  type StockMove,
} from '../../utils/stock';
import { addStockMove, deleteStockMove } from '../../utils/stockWrites';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { BIN_DAYS } from '../../utils/recycleBin';
import { StatusPill } from './StatusPill';
import { StockMoveModal, type MoveKind } from './StockMoveModal';

interface Props {
  item: StockItem;
  userId: string;
  onBack: () => void;
  /** Opens the edit window; gets the item's lines (deleting an item deletes them too) */
  onEdit: (moves: StockMove[]) => void;
}

/** One item: its card, Stock in / Stock out / Adjust, and every line in and out (like a ledger). */
export function ItemDetailsView({ item, userId, onBack, onEdit }: Props) {
  const { colors } = useTheme();
  const [moves, setMoves] = useState<StockMove[]>([]);
  const [moveKind, setMoveKind] = useState<MoveKind | null>(null);

  useEffect(() => {
    const q = query(
      collection(db, STOCK_MOVES),
      // userId filter is required by the Firestore security rules
      where('userId', '==', userId),
      where('itemId', '==', item.id)
    );
    // includeMetadataChanges: also notified when a line saved offline finishes uploading
    const unsubscribe = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
      setMoves(
        snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any), pending: d.metadata.hasPendingWrites }))
      );
    });
    return () => {
      unsubscribe();
      setMoves([]);
    };
  }, [userId, item.id]);

  const unit = unitShort(item.unit);
  // Oils / greases sold by the can / bucket are counted and priced per can / bucket
  const countPack = countPackOf(item);
  const countUnit = countPack?.label ?? unit;
  /** A buying / selling price per litre, per the can when the item is counted in cans */
  const perCount = (perUnit: number) => (countPack ? pricePerPack(perUnit, countPack.qty) : perUnit);
  // An oil / grease still counted in litres / kg (no can / bucket size yet): how to count it in cans
  const packToSet = !countPack && !item.isService && isLubricantGroup(item.group) ? SALE_PACKS.find((p) => p.unit === item.unit) : undefined;
  const status = stockStatus(item);
  const stock = Number(item.stock) || 0;
  const cost = itemCost(item);
  const history = movesWithBalance(moves);
  const stockColor =
    status === 'check' || status === 'low' ? colors.danger : status === 'out' ? colors.textSecondary : colors.text;

  const askDelete = (m: StockMove) => {
    const what = `${MOVE_LABELS[m.type] ?? 'Line'} ${formatStock(m.qty, item, { sign: true })} on ${formatDate(m.date)}`;
    if (isBillLine(m)) {
      // The bill owns this line: editing or deleting the bill changes it
      showMessage(
        'Part of a bill',
        `${what}\n${m.refLabel ?? ''}\n\nTo change it, edit or delete that ${m.type === 'purchase' ? 'purchase bill (Vendors)' : m.type === 'counter' ? 'counter sale' : 'invoice'}. The stock follows.`
      );
      return;
    }
    confirmAction(
      'Delete this line?',
      `${what}\n\nThe stock changes back by the same amount. The line stays in the Recycle Bin for ${BIN_DAYS} days.`,
      'Delete',
      () =>
        deleteStockMove(userId, item, m).catch((error) =>
          showMessage('Not deleted', `The line could not be deleted. Check the internet and try again.\n\n${error?.message ?? error}`)
        ),
      true
    );
  };

  const kv = (label: string, value: string, strong = false) => (
    <View style={styles.kv}>
      <Text style={[styles.kvLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[styles.kvValue, { color: colors.text }, strong && { fontWeight: '800' }]}>{value}</Text>
    </View>
  );

  const sub = [item.group, item.partNo && `Part no. ${item.partNo}`, item.size, item.brand].filter(Boolean).join(' · ');
  const priceNote = item.priceIncludesGst ? ' (incl. GST)' : ' + GST';

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={[styles.header, { backgroundColor: colors.primary }]}>
        <TouchableOpacity onPress={onBack} style={styles.backButton}>
          <Text style={styles.backArrow}>‹ Back</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle} numberOfLines={2}>
            {item.name}
          </Text>
          {sub ? <Text style={[styles.headerSubtitle, { color: colors.onPrimaryMuted }]}>{sub}</Text> : null}
        </View>
        <TouchableOpacity style={styles.headerEditBtn} onPress={() => onEdit(moves)}>
          <Text style={styles.headerEditBtnText}>✏️ Edit</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {item.isService ? (
            <>
              <Text style={[styles.cardLabel, { color: colors.textSecondary }]}>Service charge</Text>
              <Text style={[styles.big, { color: colors.text }]}>
                {item.sellPrice ? formatRupees(item.sellPrice) : '—'}
                {item.sellPrice ? <Text style={styles.bigUnit}>{priceNote}</Text> : null}
              </Text>
              <Text style={[styles.meta, { color: colors.textSecondary }]}>No stock is counted for services.</Text>
              {kv('GST', `${item.gstRate ?? 18}%`)}
              {item.hsn ? kv('SAC code', item.hsn) : null}
            </>
          ) : (
            <>
              <View style={styles.stockRow}>
                <Text style={[styles.cardLabel, { color: colors.textSecondary }]}>In stock</Text>
                <StatusPill status={status} />
              </View>
              <Text style={[styles.big, { color: stockColor }]}>{formatStock(stock, item)}</Text>
              <Text style={[styles.meta, { color: colors.textSecondary }]}>
                {[
                  item.rack && `Rack ${item.rack}`,
                  item.minStock ? `Min ${formatStock(item.minStock, item)}` : 'No minimum set',
                  item.buyUnit && item.buyUnitQty ? `1 ${item.buyUnit} = ${packSizeText(item.buyUnitQty, item.unit)}` : '',
                  item.checkedAt ? `Checked ${formatDate(item.checkedAt)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {packToSet ? (
                <Text style={[styles.meta, { color: colors.accent }]}>
                  {`To count it in ${packToSet.label.toLowerCase()}s: ✏️ Edit → Sold in "${packToSet.label}" → pick its size.`}
                </Text>
              ) : null}
              <View style={[styles.divider, { backgroundColor: colors.border }]} />
              {kv(
                Number(item.avgCost) > 0 ? 'Average buying' : 'Buying price',
                cost ? `${formatRupees(perCount(cost))} / ${countUnit}` : '—'
              )}
              {kv('Selling', item.sellPrice ? `${formatRupees(item.sellPrice)} / ${sellUnitLabel(item)}${priceNote}` : '—')}
              {packOf(item)
                ? kv('Pack', `1 ${packOf(item)!.label} = ${packSizeText(packOf(item)!.qty, item.unit)}${sellPack(item) ? ' · billed by the ' + packOf(item)!.label.toLowerCase() : ''}`)
                : null}
              {kv('GST', `${item.gstRate ?? 18}%${item.hsn ? ` · HSN ${item.hsn}` : ''}`)}
              {kv('Stock value', cost ? formatRupees(Math.max(stock, 0) * cost) : '—', true)}
            </>
          )}
        </View>

        {!item.isService && (
          <>
            <View style={styles.actions}>
              {(
                [
                  ['in', '+ Stock in'],
                  ['out', '− Stock out'],
                  ['adjust', 'Adjust'],
                ] as [MoveKind, string][]
              ).map(([kind, label]) => (
                <TouchableOpacity
                  key={kind}
                  style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                  onPress={() => setMoveKind(kind)}
                >
                  <Text style={[styles.actionText, { color: colors.primary }]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>HISTORY</Text>
            {history.length === 0 ? (
              <View style={[styles.empty, { borderColor: colors.border }]}>
                <Text style={{ color: colors.textSecondary, textAlign: 'center', lineHeight: 19 }}>
                  No stock lines yet.{'\n'}Tap Adjust and type how many you have today.
                </Text>
              </View>
            ) : (
              <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {history.map((m, index) => {
                  const qty = Number(m.qty) || 0;
                  // A price per can on lines of whole cans; a loose litre line keeps its price per litre
                  const byPack = isWholePacks(qty, item);
                  const linePrice = (perUnit: number) =>
                    byPack ? `${formatRupees(perCount(perUnit))} / ${countUnit}` : `${formatRupees(perUnit)}${countPack ? ` / ${unit}` : ''}`;
                  const details = [
                    formatDate(m.date),
                    m.refLabel,
                    m.reason && m.reason !== MOVE_LABELS[m.type] ? m.reason : '',
                    m.unitCost ? `at ${linePrice(m.unitCost)}` : m.unitPrice ? `sold at ${linePrice(m.unitPrice)}` : '',
                    m.note,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <TouchableOpacity
                      key={m.id}
                      onPress={() => askDelete(m)}
                      activeOpacity={0.7}
                      style={[styles.row, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.rowTitle, { color: colors.text }]}>
                          {MOVE_LABELS[m.type] ?? m.type}
                          {m.pending ? <Text style={{ color: colors.accent, fontSize: 11 }}>  ⏳ saving</Text> : null}
                        </Text>
                        <Text style={[styles.rowMeta, { color: colors.textSecondary }]}>{details}</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[styles.rowQty, { color: qty >= 0 ? colors.secondary : colors.danger }]}>
                          {formatStock(qty, item, { sign: true })}
                        </Text>
                        <Text style={[styles.rowMeta, { color: colors.textSecondary }]}>
                          left {formatStock(m.balance, item)}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
            {history.length > 0 && (
              <Text style={[styles.tip, { color: colors.textSecondary }]}>
                Tap a line to delete it. Lines from bills change with their bill.
              </Text>
            )}
          </>
        )}
      </ScrollView>

      {moveKind && (
        <StockMoveModal
          visible
          kind={moveKind}
          item={item}
          onClose={() => setMoveKind(null)}
          onSubmit={(move) => {
            addStockMove(userId, item, move);
            setMoveKind(null);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { padding: 16, paddingTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  backButton: { paddingHorizontal: 8, paddingVertical: 4 },
  backArrow: { fontSize: 18, color: '#fff', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: 'bold', color: '#fff' },
  headerSubtitle: { fontSize: 12, marginTop: 2 },
  headerEditBtn: { backgroundColor: 'rgba(255,255,255,0.18)', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16 },
  headerEditBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  card: { borderWidth: 1, borderRadius: 12, padding: 16 },
  stockRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardLabel: { fontSize: 12, fontWeight: '600' },
  big: { fontSize: 30, fontWeight: '800', marginTop: 4 },
  bigUnit: { fontSize: 13, fontWeight: '500' },
  meta: { fontSize: 12, marginTop: 4, marginBottom: 4 },
  divider: { height: 1, marginVertical: 10 },
  kv: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3, gap: 10 },
  kvLabel: { fontSize: 13 },
  kvValue: { fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14, marginBottom: 18 },
  actionBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  actionText: { fontWeight: '700', fontSize: 13.5 },
  sectionTitle: { fontSize: 12, fontWeight: '800', letterSpacing: 0.6, marginBottom: 8 },
  empty: { borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, padding: 20 },
  list: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 11, gap: 10 },
  rowTitle: { fontSize: 14, fontWeight: '600' },
  rowMeta: { fontSize: 11.5, marginTop: 2 },
  rowQty: { fontSize: 14, fontWeight: '800' },
  tip: { fontSize: 11.5, textAlign: 'center', marginTop: 8 },
});
