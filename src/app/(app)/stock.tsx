import { useContext, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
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
  createStockItemsWithCounts,
  deleteStockItem,
  deleteStockItems,
  saveStockCounts,
  setItemsGroup,
  updateStockItem,
} from '../../utils/stockWrites';
import { AddManyItemsModal } from '../../components/stock/AddManyItemsModal';
import { BulkCountModal } from '../../components/stock/BulkCountModal';
import { MoveGroupModal } from '../../components/stock/MoveGroupModal';
import { CounterSaleModal } from '../../components/stock/CounterSaleModal';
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
  const [showAddChooser, setShowAddChooser] = useState(false);
  const [showAddMany, setShowAddMany] = useState(false);
  const [showCounterSale, setShowCounterSale] = useState(false);

  // Select mode: tick many items, then move them to a group, type their counts, or delete them
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [showMoveGroup, setShowMoveGroup] = useState(false);
  const [showBulkCount, setShowBulkCount] = useState(false);

  const [handledRequest, setHandledRequest] = useState(listRequest);
  if (listRequest !== handledRequest) {
    setHandledRequest(listRequest);
    setSelectedId(null);
    setSearch('');
    setGroupFilter(requestedFilter);
    setSelectMode(false);
    setChecked([]);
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

  // Ticked items that still exist (one may have been deleted on another phone)
  const checkedSet = new Set(checked);
  const checkedItems = items.filter((i) => checkedSet.has(i.id));
  const allVisibleChecked = visible.length > 0 && visible.every((i) => checkedSet.has(i.id));
  const toggleChecked = (id: string) =>
    setChecked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const startSelect = (id?: string) => {
    setSelectMode(true);
    setChecked(id ? [id] : []);
  };
  const endSelect = () => {
    setSelectMode(false);
    setChecked([]);
  };
  const toggleAllVisible = () => {
    const visibleIds = visible.map((i) => i.id);
    setChecked((prev) =>
      allVisibleChecked ? prev.filter((id) => !visibleIds.includes(id)) : [...new Set([...prev, ...visibleIds])]
    );
  };

  const askDeleteChecked = () => {
    if (!user || !checkedItems.length) return;
    const n = checkedItems.length;
    const names = checkedItems.slice(0, 5).map((i) => `• ${i.name}`).join('\n') + (n > 5 ? `\n… and ${n - 5} more` : '');
    confirmAction(
      `Delete ${n} item${n === 1 ? '' : 's'}?`,
      `${names}\n\nTheir stock lines are deleted too. This cannot be undone.`,
      'Delete',
      () => {
        const ids = checkedItems.map((i) => i.id);
        endSelect();
        deleteStockItems(user.uid, ids).catch((error) =>
          showMessage('Not deleted', `The items could not be deleted. Check the internet and try again.\n\n${error?.message ?? error}`)
        );
      },
      true
    );
  };

  const openBulkCount = () => {
    if (!checkedItems.some((i) => !i.isService)) {
      showMessage('Only services ticked', 'Services have no stock to count. Tick stock items.');
      return;
    }
    setShowBulkCount(true);
  };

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
      {showAddChooser && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setShowAddChooser(false)}>
          <View style={[styles.chooserOverlay, { backgroundColor: colors.modalOverlay }]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setShowAddChooser(false)} accessibilityLabel="Close" />
            <View style={[styles.chooser, { backgroundColor: colors.surface }]}>
              <Text style={[styles.chooserTitle, { color: colors.text }]}>Add to stock</Text>
              {(
                [
                  ['➕ One item', 'All details: unit, prices, rack, today\'s count', () => setForm({ item: null, moves: [] })],
                  ['📝 Many items at once', 'Type one name per line (with a count if you like)', () => setShowAddMany(true)],
                  ['📄 From my old invoices', 'Item names from your old bills', () => setShowImport(true)],
                ] as [string, string, () => void][]
              ).map(([label, sub, open]) => (
                <TouchableOpacity
                  key={label}
                  style={[styles.chooserRow, { borderColor: colors.border, backgroundColor: colors.card }]}
                  onPress={() => {
                    setShowAddChooser(false);
                    open();
                  }}
                >
                  <Text style={[styles.chooserLabel, { color: colors.text }]}>{label}</Text>
                  <Text style={[styles.chooserSub, { color: colors.textSecondary }]}>{sub}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        </Modal>
      )}
      {showCounterSale && user && <CounterSaleModal userId={user.uid} onClose={() => setShowCounterSale(false)} />}
      {showAddMany && user && (
        <AddManyItemsModal
          existingNames={items.map((i) => i.name)}
          onClose={() => setShowAddMany(false)}
          onAdd={(list) => {
            createStockItemsWithCounts(user.uid, list, new Date());
            setShowAddMany(false);
            const counted = list.filter((l) => (l.openingQty ?? 0) > 0).length;
            showMessage(
              'Added',
              `${list.length} item${list.length === 1 ? '' : 's'} added${counted ? `, ${counted} with today's count` : ''}.`
            );
          }}
        />
      )}
      {showMoveGroup && (
        <MoveGroupModal
          count={checkedItems.length}
          onClose={() => setShowMoveGroup(false)}
          onPick={(group) => {
            setItemsGroup(
              checkedItems.map((i) => i.id),
              group
            );
            setShowMoveGroup(false);
            endSelect();
          }}
        />
      )}
      {showBulkCount && user && (
        <BulkCountModal
          items={checkedItems.filter((i) => !i.isService)}
          onClose={() => setShowBulkCount(false)}
          onSave={(counts, date) => {
            const changed = saveStockCounts(user.uid, counts, date);
            setShowBulkCount(false);
            endSelect();
            showMessage(
              'Counts saved',
              changed
                ? `${changed} item${changed === 1 ? '' : 's'} updated. Each change is in the item's history as "Stock count".`
                : 'Every count matches what the app shows: nothing to change.'
            );
          }}
        />
      )}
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
    const isChecked = selectMode && checkedSet.has(item.id);
    return (
      <TouchableOpacity
        style={[
          styles.row,
          { backgroundColor: isChecked ? colors.primarySoft : colors.card, borderColor: isChecked ? colors.primary : colors.border },
        ]}
        onPress={() => (selectMode ? toggleChecked(item.id) : setSelectedId(item.id))}
        onLongPress={() => (selectMode ? toggleChecked(item.id) : startSelect(item.id))}
        activeOpacity={0.7}
        accessibilityRole={selectMode ? 'checkbox' : 'button'}
        accessibilityState={selectMode ? { checked: isChecked } : undefined}
      >
        {selectMode && (
          <View
            style={[
              styles.tick,
              isChecked
                ? { backgroundColor: colors.primary, borderColor: colors.primary }
                : { backgroundColor: colors.surface, borderColor: colors.textSecondary },
            ]}
          >
            {isChecked ? <Text style={styles.tickMark}>✓</Text> : null}
          </View>
        )}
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
        {selectMode ? (
          <View style={styles.titleRow}>
            <TouchableOpacity
              style={[styles.outlineButton, { borderColor: colors.border, backgroundColor: colors.card }]}
              onPress={endSelect}
            >
              <Text style={[styles.outlineButtonText, { color: colors.text }]}>✕ Done</Text>
            </TouchableOpacity>
            <Text style={[styles.title, { color: colors.text, flex: 1, textAlign: 'center' }]}>
              {checkedItems.length} selected
            </Text>
            <TouchableOpacity
              style={[styles.outlineButton, { borderColor: colors.primary, backgroundColor: colors.card }]}
              onPress={toggleAllVisible}
            >
              <Text style={[styles.outlineButtonText, { color: colors.primary }]}>
                {allVisibleChecked ? 'Untick all' : `Tick all ${visible.length}`}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.titleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: colors.text }]}>Stock List</Text>
              <Text style={{ fontSize: 12, color: colors.textSecondary }}>
                {summary.itemCount} items{summary.serviceCount ? ` · ${summary.serviceCount} services` : ''}
              </Text>
            </View>
            {items.length > 0 && (
              <TouchableOpacity
                style={[styles.outlineButton, { borderColor: colors.border, backgroundColor: colors.card }]}
                onPress={() => startSelect()}
              >
                <Text style={[styles.outlineButtonText, { color: colors.primary }]}>☑ Select</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.addButton, { backgroundColor: colors.accent }]}
              onPress={() => setShowAddChooser(true)}
            >
              <Text style={styles.addButtonText}>+ Add</Text>
            </TouchableOpacity>
          </View>
        )}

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

            {!selectMode && (
              <TouchableOpacity
                style={[styles.counterButton, { backgroundColor: colors.primarySoft, borderColor: colors.primaryTint }]}
                onPress={() => setShowCounterSale(true)}
              >
                <Text style={[styles.counterButtonText, { color: colors.primary }]}>🧾 Counter sale (cash / UPI, no bill)</Text>
              </TouchableOpacity>
            )}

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
            <TouchableOpacity
              style={[styles.bigButton, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
              onPress={() => setShowAddMany(true)}
            >
              <Text style={[styles.bigButtonText, { color: colors.primary }]}>📝 Add many items at once</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : (
        <FlatList
          style={{ flex: 1 }}
          data={visible}
          keyExtractor={(i) => i.id}
          renderItem={renderItem}
          extraData={checked}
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
            loaded && !selectMode ? (
              <TouchableOpacity onPress={() => setShowImport(true)} style={styles.footerLink}>
                <Text style={{ color: colors.primary, fontWeight: '600' }}>📄 Add more from old invoices</Text>
              </TouchableOpacity>
            ) : undefined
          }
        />
      )}

      {/* Select mode: what to do with the ticked items */}
      {selectMode && (
        <View style={[styles.actionBar, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
          {(
            [
              ['📁 Move to group', () => setShowMoveGroup(true), colors.primary],
              ['🔢 Type counts', openBulkCount, colors.secondary],
              ['🗑 Delete', askDeleteChecked, colors.danger],
            ] as [string, () => void, string][]
          ).map(([label, onPress, color]) => (
            <TouchableOpacity
              key={label}
              style={[styles.actionBtn, { backgroundColor: color, opacity: checkedItems.length ? 1 : 0.4 }]}
              onPress={onPress}
              disabled={!checkedItems.length}
            >
              <Text style={styles.actionBtnText}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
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
  counterButton: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginBottom: 10 },
  counterButtonText: { fontWeight: '700', fontSize: 13.5 },
  outlineButton: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  outlineButtonText: { fontWeight: '700', fontSize: 13 },
  tick: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  tickMark: { color: '#fff', fontWeight: '900', fontSize: 15, lineHeight: 18 },
  actionBar: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 14, borderTopWidth: 1 },
  actionBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  actionBtnText: { color: '#fff', fontWeight: '700', fontSize: 12.5 },
  chooserOverlay: { flex: 1, justifyContent: 'center', padding: 24 },
  chooser: { borderRadius: 16, padding: 18, gap: 10 },
  chooserTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 2 },
  chooserRow: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  chooserLabel: { fontSize: 15, fontWeight: '700' },
  chooserSub: { fontSize: 12, marginTop: 2 },
});
