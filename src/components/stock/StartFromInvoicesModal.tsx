import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { collection, getDocs, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { getTransactionTimestamp } from '../../utils/dateFilters';
import {
  DEFAULT_GST_RATE,
  HOSE_BRAND,
  HOSE_GROUP,
  LUBRICANT_GROUPS,
  collectItemSuggestions,
  lubricantPack,
  formatRupees,
  guessGroup,
  type ItemSuggestion,
  type NameSource,
  type SuggestionKind,
} from '../../utils/stock';
import type { StockItemFields } from '../../utils/stockWrites';
import { stockStyles as s } from './stockStyles';

interface Props {
  visible: boolean;
  userId: string;
  /** Names already in the stock list (left out of the suggestions) */
  existingNames: string[];
  onClose: () => void;
  onAdd: (fields: StockItemFields[]) => void;
}

const num = (v: any) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
};

/** Item lines from GST invoices (website + old imported ones), app invoices and vendor bills. */
async function readNameSources(userId: string): Promise<{ sources: NameSource[]; documents: number }> {
  const mine = (name: string) => getDocs(query(collection(db, name), where('userId', '==', userId)));
  const [invoices, customerTxns, vendorTxns] = await Promise.all([
    mine('invoices'),
    mine('transactions'),
    mine('vendor_transactions'),
  ]);
  const sources: NameSource[] = [];
  let documents = 0;

  invoices.forEach((d) => {
    const inv: any = d.data();
    const items: any[] = Array.isArray(inv.items) ? inv.items : [];
    if (!items.length) return;
    documents++;
    const date = getTransactionTimestamp(inv);
    items.forEach((it) =>
      sources.push({ name: String(it?.name ?? ''), rate: num(it?.rate), gstRate: num(it?.gstRate), date, from: 'sale' })
    );
  });

  customerTxns.forEach((d) => {
    const t: any = d.data();
    // Website invoices are read above; their ledger entry links back with invoiceId
    if (t.invoiceId || !Array.isArray(t.items) || !t.items.length) return;
    documents++;
    const date = getTransactionTimestamp(t);
    t.items.forEach((it: any) =>
      sources.push({ name: String(it?.name ?? ''), rate: num(it?.price), gstRate: num(t.taxPercent), date, from: 'sale' })
    );
  });

  vendorTxns.forEach((d) => {
    const t: any = d.data();
    if (!Array.isArray(t.items) || !t.items.length) return;
    documents++;
    const date = getTransactionTimestamp(t);
    t.items.forEach((it: any) =>
      sources.push({ name: String(it?.name ?? ''), rate: num(it?.price), date, from: 'purchase' })
    );
  });

  return { sources, documents };
}

const KIND_LABELS: Record<SuggestionKind, string> = { item: 'Item', service: 'Service', skip: 'Skip' };

/**
 * Makes a starting stock list from the item names on old invoices and bills: the same name typed
 * differently counts once, and each name is guessed as a stock item, a service (welding, labour)
 * or skipped (hoses made to order, test entries). The user changes any guess before adding.
 */
export function StartFromInvoicesModal({ visible, userId, existingNames, onClose, onAdd }: Props) {
  const { colors } = useTheme();
  // The window is mounted each time it opens, so it starts by reading
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [suggestions, setSuggestions] = useState<ItemSuggestion[]>([]);
  const [documents, setDocuments] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    readNameSources(userId)
      .then(({ sources, documents: count }) => {
        if (cancelled) return;
        setSuggestions(collectItemSuggestions(sources, existingNames));
        setDocuments(count);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // Read once each time the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, userId]);

  const setKind = (key: string, kind: SuggestionKind) =>
    setSuggestions((list) =>
      list.map((x) => (x.key === key ? { ...x, kind, group: guessGroup(x.name, kind), reason: kind === x.kind ? x.reason : undefined } : x))
    );

  const items = suggestions.filter((x) => x.kind === 'item');
  const services = suggestions.filter((x) => x.kind === 'service');
  const skipped = suggestions.filter((x) => x.kind === 'skip');
  const toAdd = items.length + services.length;

  const add = () => {
    const fields: StockItemFields[] = [...items, ...services].map((x) => {
      // An oil whose name gives its can ("… 26 lit"): litres, sold by the can at the old can price
      const pack = x.kind === 'item' && LUBRICANT_GROUPS.includes(x.group) ? lubricantPack(x.name) : null;
      return {
        name: x.name,
        isService: x.kind === 'service',
        group: x.group,
        ...(x.kind === 'item' && x.group === HOSE_GROUP ? { brand: HOSE_BRAND } : {}),
        unit: pack ? pack.unit : 'pcs',
        ...(pack ? { buyUnit: pack.buyUnit, buyUnitQty: pack.buyUnitQty, sellUnit: 'pack' as const } : {}),
        gstRate: x.gstRate ?? DEFAULT_GST_RATE,
        sellPrice: x.lastSellRate,
        buyPrice: x.kind === 'item' && x.lastBuyRate ? (pack ? Math.round((x.lastBuyRate / pack.buyUnitQty) * 100) / 100 : x.lastBuyRate) : undefined,
        priceIncludesGst: false,
        source: 'old-invoices',
      };
    });
    onAdd(fields);
  };

  const renderSection = (title: string, list: ItemSuggestion[], note: string) =>
    list.length === 0 ? null : (
      <View style={{ marginBottom: 14 }}>
        <Text style={{ fontSize: 13, fontWeight: '800', color: colors.text, marginBottom: 2 }}>
          {title} ({list.length})
        </Text>
        <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginBottom: 8 }}>{note}</Text>
        {list.map((x) => (
          <View
            key={x.key}
            style={{
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.card,
              borderRadius: 10,
              padding: 10,
              marginBottom: 6,
              opacity: x.kind === 'skip' ? 0.75 : 1,
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text }}>{x.name}</Text>
            <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 2 }}>
              Billed {x.count}×
              {x.lastSellRate ? ` · last ${formatRupees(x.lastSellRate)}` : ''}
              {x.lastBuyRate ? ` · bought at ${formatRupees(x.lastBuyRate)}` : ''}
              {x.kind !== 'skip' ? ` · ${x.kind === 'service' ? 'Service' : x.group}` : ''}
            </Text>
            {x.reason ? <Text style={{ fontSize: 11, color: colors.accent, marginTop: 2 }}>{x.reason}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 8 }}>
              {(['item', 'service', 'skip'] as SuggestionKind[]).map((k) => {
                const active = x.kind === k;
                return (
                  <TouchableOpacity
                    key={k}
                    onPress={() => setKind(x.key, k)}
                    style={[
                      s.chip,
                      { paddingVertical: 5, flex: 1, alignItems: 'center' },
                      active
                        ? { backgroundColor: colors.primary, borderColor: colors.primary }
                        : { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <Text style={[s.chipText, { color: active ? '#fff' : colors.textSecondary }]}>{KIND_LABELS[k]}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ))}
      </View>
    );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent style={{ height: '92%' }}>
          <Text style={[s.modalTitle, { color: colors.text }]}>Start from my old invoices</Text>
          {loading ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <ActivityIndicator color={colors.primary} />
              <Text style={{ color: colors.textSecondary }}>Reading your invoices and bills…</Text>
            </View>
          ) : error ? (
            <View style={{ flex: 1, justifyContent: 'center' }}>
              <Text style={{ color: colors.danger, textAlign: 'center' }}>
                Could not read your invoices. Check the internet and try again.{'\n\n'}
                {error}
              </Text>
            </View>
          ) : (
            <>
              <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
                {suggestions.length
                  ? `${suggestions.length} different names on ${documents} invoices and bills. Check each guess, then add.`
                  : 'No new item names found on your invoices and bills.'}
              </Text>
              <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
                {renderSection('Stock items', items, "Things you keep on the shelf. Their stock starts at 0: use Adjust to type today's count.")}
                {renderSection('Services', services, "Work you charge for (welding, labour). They get a price, but no stock.")}
                {renderSection('Skipped', skipped, "Not added. Tap Item or Service on any of them to add it.")}
              </ScrollView>
            </>
          )}
          <View style={s.buttons}>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
              <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.button, { backgroundColor: toAdd && !loading ? colors.primary : colors.border }]}
              disabled={!toAdd || loading}
              onPress={add}
            >
              <Text style={[s.buttonText, { color: '#fff' }]}>{toAdd ? `Add ${toAdd}` : 'Add'}</Text>
            </TouchableOpacity>
          </View>
        </SheetContent>
      </View>
    </Modal>
  );
}
