import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { getTransactionTimestamp } from '../../utils/dateFilters';
import { useStockItems } from '../../hooks/useStockItems';
import { formatRupees, lineFigures, parseNumber, round2, type EditableStockLine } from '../../utils/stock';
import { COUNTER_SALES, dayKey, deleteCounterSale, saveCounterSale, type CounterSaleLine } from '../../utils/stockWrites';
import { assemblySummary, isHoseItem } from '../../utils/hoseAssembly';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { BIN_DAYS } from '../../utils/recycleBin';
import { StockLinesEditor } from './StockLinesEditor';
import { HoseAssemblyModal, type AssemblyLine } from './HoseAssemblyModal';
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
  // Hose assemblies sold (one line each), and the one being made / changed
  const [assemblies, setAssemblies] = useState<(AssemblyLine & { key: string })[]>([]);
  const [assemblyFor, setAssemblyFor] = useState<{ key?: string } | null>(null);
  const hasHoses = stockItems.some(isHoseItem);
  const assemblyTotal = (a: AssemblyLine) => round2((parseNumber(a.quantity) || 0) * (parseNumber(a.price) || 0));
  const putAssembly = (line: AssemblyLine) => {
    const key = assemblyFor?.key;
    setAssemblyFor(null);
    setAssemblies((prev) => (key ? prev.map((a) => (a.key === key ? { ...line, key } : a)) : [...prev, { ...line, key: `a${Date.now()}` }]));
  };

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

  const total = round2(
    lines.reduce((sum, l) => sum + lineFigures(l, stockById.get(l.itemId)).total, 0) +
      assemblies.reduce((sum, a) => sum + assemblyTotal(a), 0)
  );
  const hasLines = lines.length + assemblies.length > 0;
  const todayTotal = round2(today.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0));
  const todayUpi = round2(today.filter((sale) => sale.paidBy === 'upi').reduce((sum, sale) => sum + (Number(sale.total) || 0), 0));

  const save = () => {
    if (!hasLines) {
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
    for (const a of assemblies) {
      sold.push({
        itemId: '',
        name: a.name,
        quantity: parseNumber(a.quantity) || 0,
        unit: 'pcs',
        price: parseNumber(a.price) || 0,
        total: assemblyTotal(a),
        assembly: a.assembly,
      });
    }
    saveCounterSale(userId, sold, paidBy, stockById);
    setLines([]);
    setAssemblies([]);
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
        <SheetContent style={{ height: '92%' }}>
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
            {assemblies.map((a) => (
              <TouchableOpacity
                key={a.key}
                onPress={() => setAssemblyFor({ key: a.key })}
                style={{ borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 10, padding: 10, marginBottom: 8 }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>{`🔧 ${a.name}`}</Text>
                    <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 2 }}>{assemblySummary(a.assembly)}</Text>
                    <Text style={{ fontSize: 12.5, color: colors.text, marginTop: 4 }}>
                      {`${a.quantity} × ${formatRupees(parseNumber(a.price) || 0)} = `}
                      <Text style={{ fontWeight: '800' }}>{formatRupees(assemblyTotal(a))}</Text>
                      <Text style={{ color: colors.primary, fontWeight: '700' }}>{'   Change'}</Text>
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => setAssemblies((prev) => prev.filter((x) => x.key !== a.key))}
                    accessibilityLabel="Remove hose assembly"
                  >
                    <Text style={{ color: colors.danger, fontWeight: '800', fontSize: 15, paddingHorizontal: 4 }}>✕</Text>
                  </TouchableOpacity>
                </View>
              </TouchableOpacity>
            ))}

            <StockLinesEditor items={stockItems} lines={lines} onChange={setLines} mode="sale" />

            {hasHoses && (
              <TouchableOpacity
                onPress={() => setAssemblyFor({})}
                style={{
                  borderWidth: 1,
                  borderStyle: 'dashed',
                  borderColor: colors.primary,
                  backgroundColor: colors.primarySoft,
                  borderRadius: 8,
                  paddingVertical: 10,
                  alignItems: 'center',
                  marginBottom: 10,
                }}
              >
                <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 13.5 }}>🔧 Add hose assembly</Text>
              </TouchableOpacity>
            )}

            {hasLines && (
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
        </SheetContent>
      </KeyboardAvoidingView>
      {assemblyFor && (
        <HoseAssemblyModal
          items={stockItems}
          includeGst
          initial={assemblyFor.key ? assemblies.find((a) => a.key === assemblyFor.key) : undefined}
          onClose={() => setAssemblyFor(null)}
          onDone={putAssembly}
        />
      )}
    </Modal>
  );
}
