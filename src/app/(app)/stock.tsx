import { useContext, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import {
  STOCK_GROUPS,
  STOCK_ITEMS,
  formatQty,
  formatRupees,
  matchesStockSearch,
  needsAttention,
  sortItemsByName,
  stockStatus,
  summarizeStock,
  type StockItem,
  type StockMove,
} from '../../utils/stock';
import {
  createStockItem,
  createStockItems,
  deleteStockItem,
  updateStockItem,
} from '../../utils/stockWrites';
import { ItemDetailsView } from '../../components/stock/ItemDetailsView';
import { ItemFormModal } from '../../components/stock/ItemFormModal';
import { StartFromInvoicesModal } from '../../components/stock/StartFromInvoicesModal';
import { StatusPill } from '../../components/stock/StatusPill';
import { confirmAction, showMessage } from '../../utils/dialogs';

const ALL = 'All';
const ATTENTION = 'Attention';

export default function StockScreen() {
  const { user } = useContext(AuthContext);
  const { colors } = useTheme();

  // "Stock" in the menu opens the list (?list=<time>); the dashboard's low-stock card adds ?filter=attention
  const { list: listRequest, filter: filterRequest } = useLocalSearchParams<{ list?: string; filter?: string }>();
  const requestedFilter = filterRequest === 'attention' ? ATTENTION : ALL;

  const [items, setItems] = useState<StockItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState('');
  // The first time the screen opens it starts with the requested filter; later requests are handled below
  const [groupFilter, setGroupFilter] = useState(requestedFilter);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Add / edit window: item null = new item; moves = the item's lines (deleted with it)
  const [form, setForm] = useState<{ item: StockItem | null; moves: StockMove[] } | null>(null);
  const [showImport, setShowImport] = useState(false);

  const [handledRequest, setHandledRequest] = useState(listRequest);
  if (listRequest !== handledRequest) {
    setHandledRequest(listRequest);
    setSelectedId(null);
    setSearch('');
    setGroupFilter(requestedFilter);
  }

  useEffect(() => {
    if (!user) return;
    const q = query(collection(db, STOCK_ITEMS), where('userId', '==', user.uid));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setItems(sortItemsByName(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as StockItem)));
      setLoaded(true);
    });
    return unsubscribe;
  }, [user]);

  const summary = useMemo(() => summarizeStock(items), [items]);

  // Group chips: the standard groups that have items, then any other group names in use
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    items.forEach((i) => counts.set(i.group || 'Others', (counts.get(i.group || 'Others') ?? 0) + 1));
    const known = STOCK_GROUPS.filter((g) => counts.has(g));
    const others = [...counts.keys()].filter((g) => !STOCK_GROUPS.includes(g)).sort();
    return [...known, ...others].map((g) => ({ group: g, count: counts.get(g) ?? 0 }));
  }, [items]);

  const visible = useMemo(
    () =>
      items.filter(
        (i) =>
          matchesStockSearch(i, search) &&
          (groupFilter === ALL ||
            (groupFilter === ATTENTION ? needsAttention(i) : (i.group || 'Others') === groupFilter))
      ),
    [items, search, groupFilter]
  );

  const selectedItem = selectedId ? items.find((i) => i.id === selectedId) : undefined;

  const askDeleteItem = (item: StockItem, moves: StockMove[]) => {
    confirmAction(
      'Delete item?',
      `"${item.name}" and its ${moves.length} stock line${moves.length === 1 ? '' : 's'} will be deleted.`,
      'Delete',
      () => {
        deleteStockItem(item.id, moves);
        setForm(null);
        setSelectedId(null);
      },
      true
    );
  };

  const windows = (
    <>
      {form && user && (
        <ItemFormModal
          visible
          item={form.item}
          allItems={items}
          onClose={() => setForm(null)}
          onSubmit={(fields, opening) => {
            if (form.item) updateStockItem(form.item.id, fields);
            else createStockItem(user.uid, fields, opening);
            setForm(null);
          }}
          onDelete={form.item ? () => askDeleteItem(form.item as StockItem, form.moves) : undefined}
        />
      )}
      {showImport && user && (
        <StartFromInvoicesModal
          visible
          userId={user.uid}
          existingNames={items.map((i) => i.name)}
          onClose={() => setShowImport(false)}
          onAdd={(fields) => {
            createStockItems(user.uid, fields);
            setShowImport(false);
            const services = fields.filter((f) => f.isService).length;
            const stockItems = fields.length - services;
            showMessage(
              'Added',
              `${stockItems} item${stockItems === 1 ? '' : 's'} and ${services} service${services === 1 ? '' : 's'} added.\n\n` +
                "Their stock is 0 for now. Open an item and tap Adjust to type how many you have, and Edit to set the unit (feet, litre…), rack and minimum."
            );
          }}
        />
      )}
    </>
  );

  if (selectedItem && user) {
    return (
      <>
        <ItemDetailsView
          item={selectedItem}
          userId={user.uid}
          onBack={() => setSelectedId(null)}
          onEdit={(moves) => setForm({ item: selectedItem, moves })}
        />
        {windows}
      </>
    );
  }

  const chip = (key: string, label: string, active: boolean, warn = false) => (
    <TouchableOpacity
      key={key}
      onPress={() => setGroupFilter(active && key !== ALL ? ALL : key)}
      style={[
        styles.chip,
        active
          ? { backgroundColor: warn ? colors.danger : colors.primary, borderColor: warn ? colors.danger : colors.primary }
          : { backgroundColor: colors.card, borderColor: warn ? colors.dangerBorder : colors.border },
      ]}
    >
      <Text style={[styles.chipText, { color: active ? '#fff' : warn ? colors.danger : colors.text }]}>{label}</Text>
    </TouchableOpacity>
  );

  const renderItem = ({ item }: { item: StockItem }) => {
    const status = stockStatus(item);
    const meta = [item.rack && `Rack ${item.rack}`, item.group, item.partNo, item.size].filter(Boolean).join(' · ');
    const qtyColor =
      status === 'check' || status === 'low' ? colors.danger : status === 'out' ? colors.textSecondary : colors.text;
    return (
      <TouchableOpacity
        style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}
        onPress={() => setSelectedId(item.id)}
        activeOpacity={0.7}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
            {item.name}
          </Text>
          {meta ? (
            <Text style={[styles.meta, { color: colors.textSecondary }]} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
        <View style={styles.qtyBox}>
          {item.isService ? (
            <>
              <Text style={[styles.qty, { color: colors.text }]}>{item.sellPrice ? formatRupees(item.sellPrice) : '—'}</Text>
              <Text style={[styles.meta, { color: colors.textSecondary }]}>service</Text>
            </>
          ) : (
            <>
              <Text style={[styles.qty, { color: qtyColor }]}>{formatQty(item.stock, item.unit)}</Text>
              <StatusPill status={status} />
            </>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  const emptyList = loaded && items.length === 0;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.top}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: colors.text }]}>Stock List</Text>
            <Text style={{ fontSize: 12, color: colors.textSecondary }}>
              {summary.itemCount} items{summary.serviceCount ? ` · ${summary.serviceCount} services` : ''}
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.addButton, { backgroundColor: colors.accent }]}
            onPress={() => setForm({ item: null, moves: [] })}
          >
            <Text style={styles.addButtonText}>+ Add Item</Text>
          </TouchableOpacity>
        </View>

        {!emptyList && (
          <>
            <View style={[styles.summary, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.summaryCell}>
                <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>Items</Text>
                <Text style={[styles.summaryValue, { color: colors.text }]}>{summary.itemCount}</Text>
              </View>
              <View style={[styles.summaryCell, styles.summaryDivider, { borderColor: colors.border }]}>
                <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>Stock value</Text>
                <Text style={[styles.summaryValue, { color: colors.text }]}>{formatRupees(Math.round(summary.value))}</Text>
              </View>
              <TouchableOpacity
                style={[styles.summaryCell, styles.summaryDivider, { borderColor: colors.border }]}
                onPress={() => setGroupFilter(groupFilter === ATTENTION ? ALL : ATTENTION)}
              >
                <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>Low / check</Text>
                <Text style={[styles.summaryValue, { color: summary.attentionCount ? colors.danger : colors.text }]}>
                  {summary.attentionCount}
                </Text>
              </TouchableOpacity>
            </View>

            <TextInput
              style={[styles.search, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
              placeholder="🔍 Search name, part no., size or rack…"
              placeholderTextColor="#999"
              value={search}
              onChangeText={setSearch}
            />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {chip(ALL, `All ${items.length}`, groupFilter === ALL)}
              {summary.attentionCount > 0 &&
                chip(ATTENTION, `Low / check ${summary.attentionCount}`, groupFilter === ATTENTION, true)}
              {groupCounts.map(({ group, count }) => chip(group, `${group} ${count}`, groupFilter === group))}
            </ScrollView>
          </>
        )}
      </View>

      {emptyList ? (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={{ fontSize: 34 }}>📦</Text>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>Your stock list is empty</Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              Start with the item names from your old invoices, or add items one by one.
            </Text>
            <TouchableOpacity
              style={[styles.bigButton, { backgroundColor: colors.primary }]}
              onPress={() => setShowImport(true)}
            >
              <Text style={styles.bigButtonText}>📄 Start from my old invoices</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.bigButton, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
              onPress={() => setForm({ item: null, moves: [] })}
            >
              <Text style={[styles.bigButtonText, { color: colors.primary }]}>+ Add an item</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(i) => i.id}
          renderItem={renderItem}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            loaded ? (
              <Text style={[styles.noMatch, { color: colors.textSecondary }]}>
                {groupFilter === ATTENTION ? 'Nothing is low on stock.' : 'No items match your search.'}
              </Text>
            ) : undefined
          }
          ListFooterComponent={
            loaded ? (
              <TouchableOpacity onPress={() => setShowImport(true)} style={styles.footerLink}>
                <Text style={{ color: colors.primary, fontWeight: '600' }}>📄 Add more from old invoices</Text>
              </TouchableOpacity>
            ) : undefined
          }
        />
      )}

      {windows}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  top: { paddingHorizontal: 16, paddingTop: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 10 },
  title: { fontSize: 18, fontWeight: 'bold' },
  addButton: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8 },
  addButtonText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  summary: { flexDirection: 'row', borderWidth: 1, borderRadius: 12, marginBottom: 12 },
  summaryCell: { flex: 1, alignItems: 'center', paddingVertical: 9, paddingHorizontal: 4 },
  summaryDivider: { borderLeftWidth: 1 },
  summaryLabel: { fontSize: 11 },
  summaryValue: { fontSize: 15, fontWeight: '800', marginTop: 1 },
  search: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, fontSize: 14, marginBottom: 10 },
  chips: { gap: 6, paddingBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1 },
  chipText: { fontSize: 12.5, fontWeight: '600' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
    gap: 10,
  },
  name: { fontSize: 14.5, fontWeight: '600' },
  meta: { fontSize: 11.5, marginTop: 2 },
  qtyBox: { alignItems: 'flex-end', gap: 4 },
  qty: { fontSize: 14.5, fontWeight: '800' },
  noMatch: { textAlign: 'center', marginTop: 30 },
  footerLink: { alignItems: 'center', paddingVertical: 16 },
  emptyCard: { borderWidth: 1, borderRadius: 14, padding: 22, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  emptyText: { fontSize: 13.5, textAlign: 'center', lineHeight: 19, marginBottom: 8 },
  bigButton: { alignSelf: 'stretch', paddingVertical: 13, borderRadius: 10, alignItems: 'center' },
  bigButtonText: { color: '#fff', fontWeight: '700', fontSize: 14.5 },
});
