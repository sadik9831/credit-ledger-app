import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { getTransactionTimestamp } from '../../utils/dateFilters';
import { useStockItems } from '../../hooks/useStockItems';
import { formatRupees, lineFigures, round2, type EditableStockLine } from '../../utils/stock';
import { COUNTER_SALES, dayKey, deleteCounterSale, saveCounterSale, type CounterSaleLine } from '../../utils/stockWrites';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { BIN_DAYS } from '../../utils/recycleBin';
import { StockLinesEditor } from './StockLinesEditor';
import { stockStyles as s } from './stockStyles';

interface Props {
  userId: string;
  onClose: () => void;
}

interface CounterSale {
  id: string;
  date?: any;
  items?: CounterSaleLine[];
  total?: number;
  paidBy?: 'cash' | 'upi';
  pending?: boolean;
}

const timeText = (raw: any) => {
  const ms = getTransactionTimestamp(raw);
  return ms ? new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
};

/**
 * Counter sale: a walk-in customer pays and leaves, no bill. Items picked from stock go out of
 * stock; Cash or UPI is noted so the day's money matches. Today's sales are listed below.
 */
export function CounterSaleModal({ userId, onClose }: Props) {
  const { colors } = useTheme();
  const stockItems = useStockItems(userId);
  const stockById = new Map(stockItems.map((i) => [i.id, i]));
  const [lines, setLines] = useState<EditableStockLine[]>([]);
  const [paidBy, setPaidBy] = useState<'cash' | 'upi'>('cash');
  const [today, setToday] = useState<CounterSale[]>([]);

  useEffect(() => {
    const q = query(collection(db, COUNTER_SALES), where('userId', '==', userId), where('day', '==', dayKey(new Date())));
    return onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
      setToday(
        snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as any), pending: d.metadata.hasPendingWrites }) as CounterSale)
          .sort((a, b) => getTransactionTimestamp(b.date) - getTransactionTimestamp(a.date))
      );
    });
  }, [userId]);

  const total = round2(lines.reduce((sum, l) => sum + lineFigures(l, stockById.get(l.itemId)).total, 0));
  const todayTotal = round2(today.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0));
  const todayUpi = round2(today.filter((sale) => sale.paidBy === 'upi').reduce((sum, sale) => sum + (Number(sale.total) || 0), 0));

  const save = () => {
    if (!lines.length) {
      showMessage('No items', 'Add the items sold.');
      return;
    }
    const sold: CounterSaleLine[] = [];
    for (const l of lines) {
      const item = stockById.get(l.itemId);
      const f = lineFigures(l, item);
      if (!item || !(f.qty > 0)) {
        showMessage('Check the items', `Type the quantity for ${item?.name ?? 'every item'}, or remove it.`);
        return;
      }
      sold.push({ itemId: l.itemId, name: item.name, quantity: f.qty, unit: item.unit, price: round2(f.rate), total: f.total });
    }
    saveCounterSale(userId, sold, paidBy, stockById);
    setLines([]);
    setPaidBy('cash');
  };

  const askDelete = (sale: CounterSale) =>
    confirmAction(
      'Delete this counter sale?',
      `${formatRupees(sale.total)} at ${timeText(sale.date)}\n${(sale.items || []).map((i) => `• ${i.name}`).join('\n')}\n\nIts items come back into stock. The sale stays in the Recycle Bin for ${BIN_DAYS} days.`,
      'Delete',
      () => {
        deleteCounterSale(userId, sale.id, stockById).catch((error) =>
          showMessage('Not deleted', `${error?.message ?? error}`)
        );
      },
      true
    );

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[s.modalContent, { backgroundColor: colors.surface, height: '92%' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={[s.modalTitle, { color: colors.text }]}>🧾 Counter sale</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close">
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.textSecondary }}>Close</Text>
            </TouchableOpacity>
          </View>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
            No customer, no bill. Items go out of stock; prices include GST.
          </Text>

          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <StockLinesEditor items={stockItems} lines={lines} onChange={setLines} mode="sale" />

            {lines.length > 0 && (
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingVertical: 8 }}>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text }}>Total</Text>
                  <Text style={{ fontSize: 20, fontWeight: '800', color: colors.text }}>{formatRupees(total)}</Text>
                </View>
                <Text style={[s.label, { color: colors.textSecondary }]}>Paid by</Text>
                <View style={s.chips}>
                  {(['cash', 'upi'] as const).map((p) => {
                    const active = paidBy === p;
                    return (
                      <TouchableOpacity
                        key={p}
                        onPress={() => setPaidBy(p)}
                        style={[
                          s.chip,
                          { paddingHorizontal: 22 },
                          active
                            ? { backgroundColor: colors.primary, borderColor: colors.primary }
                            : { backgroundColor: colors.surface, borderColor: colors.border },
                        ]}
                      >
                        <Text style={[s.chipText, { color: active ? '#fff' : colors.text }]}>{p === 'cash' ? '💵 Cash' : '📲 UPI'}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <TouchableOpacity
                  style={{ backgroundColor: colors.primary, paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 4 }}
                  onPress={save}
                >
                  <Text style={[s.buttonText, { color: '#fff' }]}>Save sale · {formatRupees(total)}</Text>
                </TouchableOpacity>
              </>
            )}

            <View style={{ marginTop: 22, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: colors.text }}>
                Today: {today.length} sale{today.length === 1 ? '' : 's'} · {formatRupees(todayTotal)}
              </Text>
              {today.length > 0 && (
                <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                  Cash {formatRupees(round2(todayTotal - todayUpi))} · UPI {formatRupees(todayUpi)}
                </Text>
              )}
              {today.map((sale) => (
                <TouchableOpacity
                  key={sale.id}
                  onPress={() => askDelete(sale)}
                  style={{ flexDirection: 'row', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.border }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, color: colors.text }} numberOfLines={2}>
                      {(sale.items || []).map((i) => i.name).join(', ')}
                    </Text>
                    <Text style={{ fontSize: 11, color: colors.textSecondary, marginTop: 1 }}>
                      {timeText(sale.date)} · {sale.paidBy === 'upi' ? 'UPI' : 'Cash'}
                      {sale.pending ? ' · ⏳ saving' : ''}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: colors.text }}>{formatRupees(sale.total)}</Text>
                </TouchableOpacity>
              ))}
              {today.length > 0 && (
                <Text style={{ fontSize: 11, color: colors.textSecondary, marginTop: 6 }}>Tap a sale to delete it.</Text>
              )}
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
