import { useContext, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { collection, onSnapshot, query, where, writeBatch } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import {
  MAX_GROUP_NAME,
  OTHERS_GROUP,
  groupKey,
  isOwnGroup,
  matchGroupName,
  normalizeGroup,
  sameGroup,
  tidyGroupName,
  STOCK_ITEMS,
  formatStock,
  formatRupees,
  itemNameKey,
  matchesStockSearch,
  needsAttention,
  sortItemsByName,
  stockStatus,
  summarizeStock,
  type StockItem,
  type StockMove,
} from '../../utils/stock';
import {
  cardBuyPrice,
  createStockItem,
  createStockItems,
  createStockItemsWithCounts,
  deleteStockItems,
  rememberBillNames,
  setItemsGroup,
  stockInFromBill,
  updateStockItem,
  type BillStockIn,
} from '../../utils/stockWrites';
import { billLineInItemUnit, type ParsedBill } from '../../utils/billPdf';
import { BillPdfModal, type BillPdfResult } from '../../components/stock/BillPdfModal';
import { BillReadButtons } from '../../components/stock/BillReadButtons';
import { AddManyItemsModal } from '../../components/stock/AddManyItemsModal';
import { StockCheckModal } from '../../components/stock/StockCheckModal';
import { StockReportsView } from '../../components/stock/StockReportsView';
import { MoveGroupModal } from '../../components/stock/MoveGroupModal';
import { CounterSaleModal } from '../../components/stock/CounterSaleModal';
import { ItemDetailsView } from '../../components/stock/ItemDetailsView';
import { ItemFormModal } from '../../components/stock/ItemFormModal';
import { StartFromInvoicesModal } from '../../components/stock/StartFromInvoicesModal';
import { StatusPill } from '../../components/stock/StatusPill';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { BIN_DAYS } from '../../utils/recycleBin';
import { useBackHandler } from '../../hooks/useBackHandler';
import { useStockGroups } from '../../hooks/useStockGroups';
import { MicButton, micInBox } from '../../components/voice/MicButton';
import { stockSearchWords, stockVoiceScore } from '../../utils/voiceText';
import { useBusiness } from '../../context/BusinessContext';

// Chip keys that no group name can be
const ALL = '\u0000all';
const ATTENTION = '\u0000attention';

export default function StockScreen() {
  const { user } = useContext(AuthContext);
  const { colors } = useTheme();
  const { profile, updateProfile } = useBusiness();
  const savedGroups = profile.stockGroups;

  // "Stock" in the menu opens the list (?list=<time>); the dashboard's low-stock card adds ?filter=attention;
  // Reports → "Stock reports" adds ?view=reports
  const { list: listRequest, filter: filterRequest, view: viewRequest } = useLocalSearchParams<{ list?: string; filter?: string; view?: string }>();
  const requestedFilter = filterRequest === 'attention' ? ATTENTION : ALL;

  const [items, setItems] = useState<StockItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState('');
  // The search was spoken: items that fit most of the words, best first
  const [voiceSearch, setVoiceSearch] = useState(false);
  // The first time the screen opens it starts with the requested filter; later requests are handled below
  const [groupFilter, setGroupFilter] = useState(requestedFilter);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Add / edit window: item null = new item; moves = the item's lines (deleted with it)
  const [form, setForm] = useState<{ item: StockItem | null; moves: StockMove[] } | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [showAddChooser, setShowAddChooser] = useState(false);
  const [showAddMany, setShowAddMany] = useState(false);
  const [showCounterSale, setShowCounterSale] = useState(false);
  // Stock in from a bill (PDF or photo), without a vendor: read, then checked
  const [showBillIn, setShowBillIn] = useState(false);
  const [billForStock, setBillForStock] = useState<{ bill: ParsedBill; fromPhoto: boolean } | null>(null);

  // Select mode: tick many items, then move them to a group, type their counts, or delete them
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [showMoveGroup, setShowMoveGroup] = useState(false);
  // Stock check: 'choose' = pick a rack / group first; or these items (ticked ones, items below zero)
  const [check, setCheck] = useState<'choose' | { title: string; itemIds: string[]; fromSelection?: boolean } | null>(null);
  const [showReports, setShowReports] = useState(viewRequest === 'reports');
  // Opened from the Reports screen: going back returns there
  const [reportsFromLink, setReportsFromLink] = useState(viewRequest === 'reports');
  // A group being made or renamed, and the name typed
  const [groupName, setGroupName] = useState<{ from?: string } | null>(null);
  const [groupText, setGroupText] = useState('');

  const [handledRequest, setHandledRequest] = useState(listRequest);
  if (listRequest !== handledRequest) {
    setHandledRequest(listRequest);
    setSelectedId(null);
    setSearch('');
    setVoiceSearch(false);
    setGroupFilter(requestedFilter);
    setSelectMode(false);
    setChecked([]);
    setShowReports(viewRequest === 'reports');
    setReportsFromLink(viewRequest === 'reports');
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

  const groups = useStockGroups(items);
  // Group chips: the groups that have items (old group names count as their new group), and the
  // user's own groups even while empty
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    items.forEach((i) => {
      const key = groupKey(i.group);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    const saved = new Set((savedGroups ?? []).map(groupKey));
    return groups
      .filter((g) => counts.has(groupKey(g)) || saved.has(groupKey(g)))
      .map((g) => ({ group: g, count: counts.get(groupKey(g)) ?? 0 }));
  }, [items, groups, savedGroups]);

  const visible = useMemo(() => {
    const inFilter = (i: StockItem) =>
      groupFilter === ALL || (groupFilter === ATTENTION ? needsAttention(i) : sameGroup(i.group, groupFilter));
    if (voiceSearch && search.trim()) {
      // Spoken: sizes must match ("half inch" = 1/2"), other words may sound alike; best first
      const words = stockSearchWords(search);
      return items
        .filter(inFilter)
        .map((item, index) => ({
          item,
          index,
          score: stockVoiceScore(
            words,
            [item.name, item.partNo, item.size, item.brand, item.group, item.rack].filter(Boolean).join(' | ')
          ),
        }))
        .filter((r) => r.score >= 0.5)
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map((r) => r.item);
    }
    return items.filter((i) => matchesStockSearch(i, search) && inFilter(i));
  }, [items, search, groupFilter, voiceSearch]);

  // One of the user's own groups is shown: it can be renamed or deleted
  const ownGroup = groupFilter !== ALL && groupFilter !== ATTENTION && isOwnGroup(groupFilter) ? groupFilter : null;
  const ownGroupCount = ownGroup ? items.filter((i) => sameGroup(i.group, ownGroup)).length : 0;

  const openGroupName = (from?: string) => {
    setGroupText(from ?? '');
    setGroupName({ from });
  };

  /** A new group is saved (it shows while empty); a renamed one takes its items with it. */
  const submitGroupName = () => {
    if (!groupName) return;
    const tidy = tidyGroupName(groupText);
    if (!tidy) {
      showMessage('Group name', 'Type a name for the group, e.g. Pumps.');
      return;
    }
    const from = groupName.from;
    const saved = savedGroups ?? [];
    if (!from) {
      const name = matchGroupName(tidy, groups);
      setGroupName(null);
      setGroupFilter(name);
      if (!isOwnGroup(name) || saved.some((g) => sameGroup(g, name))) {
        showMessage('Already a group', `"${name}" is already a group.`);
        return;
      }
      updateProfile({ stockGroups: [...saved, name] });
      return;
    }
    // Only the spelling changed ("pumps" → "Pumps"), or a new name; a name that is another group joins them
    const name = sameGroup(tidy, from) ? normalizeGroup(tidy) : matchGroupName(tidy, groups);
    const moving = items.filter((i) => sameGroup(i.group, from));
    const rename = () => {
      setGroupName(null);
      if (moving.length) setItemsGroup(moving, name);
      const rest = saved.filter((g) => !sameGroup(g, from) && !sameGroup(g, name));
      updateProfile({ stockGroups: isOwnGroup(name) ? [...rest, name] : rest });
      setGroupFilter(name);
    };
    if (name === from) {
      setGroupName(null);
      return;
    }
    const other = groups.find((g) => sameGroup(g, name) && !sameGroup(g, from));
    if (other && moving.length) {
      confirmAction(
        'Join the groups?',
        `"${other}" is already a group. Move the ${moving.length} item${moving.length === 1 ? '' : 's'} of "${from}" into "${other}"?`,
        'Move',
        rename
      );
      return;
    }
    rename();
  };

  const askDeleteGroup = (group: string) => {
    const inGroup = items.filter((i) => sameGroup(i.group, group));
    const n = inGroup.length;
    confirmAction(
      `Delete group "${group}"?`,
      n
        ? `Its ${n} item${n === 1 ? '' : 's'} move${n === 1 ? 's' : ''} to ${OTHERS_GROUP}. The items are not deleted.`
        : 'It has no items.',
      'Delete group',
      () => {
        if (n) setItemsGroup(inGroup, OTHERS_GROUP);
        updateProfile({ stockGroups: (savedGroups ?? []).filter((g) => !sameGroup(g, group)) });
        setGroupFilter(ALL);
      },
      true
    );
  };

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

  const closeReports = () => {
    setShowReports(false);
    if (reportsFromLink) {
      setReportsFromLink(false);
      if (router.canGoBack()) router.back();
    }
  };

  // Phone back: an open item goes back to the list (or the reports), the reports to the list,
  // ticking stops; then back to the previous screen
  useBackHandler(() => {
    if (selectedId) {
      setSelectedId(null);
      return true;
    }
    if (showReports) {
      closeReports();
      return true;
    }
    if (selectMode) {
      endSelect();
      return true;
    }
    return false;
  });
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
      `${names}\n\nTheir stock lines go too. You can bring them back from the Recycle Bin for ${BIN_DAYS} days.`,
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
    const toCount = checkedItems.filter((i) => !i.isService);
    if (!toCount.length) {
      showMessage('Only services ticked', 'Services have no stock to count. Tick stock items.');
      return;
    }
    setCheck({ title: `Update stock (${toCount.length} items)`, itemIds: toCount.map((i) => i.id), fromSelection: true });
  };

  /** The checked bill's items go into stock (new items are made first, in the same save). */
  const applyStockBill = (result: BillPdfResult) => {
    setBillForStock(null);
    if (!user) return;
    const itemsById = new Map(items.map((i) => [i.id, i]));
    const batch = writeBatch(db);
    const remember: { itemId: string; billName: string }[] = [];
    const lines: BillStockIn[] = [];
    let made = 0;
    for (const line of result.lines) {
      const billLine = { qty: line.qty, unit: line.billUnit, rate: line.rate, alt: line.alt };
      let item = line.itemId ? itemsById.get(line.itemId) : undefined;
      if (line.action === 'new' && line.newItem) {
        const fields = {
          ...line.newItem,
          isService: false,
          priceIncludesGst: false,
          buyPrice: cardBuyPrice(billLineInItemUnit(billLine, line.newItem).unitCost),
          billNames: [line.billName],
          source: 'bill-stock-in',
        };
        const id = createStockItem(user.uid, fields, null, batch);
        item = { id, ...fields, stock: 0, avgCost: null };
        made += 1;
      } else if (item && itemNameKey(item.name) !== itemNameKey(line.billName)) {
        if (!(item.billNames || []).some((n) => itemNameKey(n) === itemNameKey(line.billName))) {
          remember.push({ itemId: item.id, billName: line.billName });
        }
      }
      if (!item) continue;
      const { qty, unitCost } = billLineInItemUnit(billLine, item);
      lines.push({ item, qty, unitCost });
    }
    const count = stockInFromBill(user.uid, lines, { billNo: result.billNo || undefined, date: result.date ?? new Date() }, batch);
    rememberBillNames(remember);
    showMessage(
      'Added to stock',
      `${count} item${count === 1 ? '' : 's'} from the bill ${count === 1 ? 'is' : 'are'} in stock now${made ? ` (${made} new)` : ''}. ` +
        `Each shows in the item's history as "Stock in · Bought".`
    );
  };

  const askDeleteItem = (item: StockItem, moves: StockMove[]) => {
    confirmAction(
      'Delete item?',
      `"${item.name}" and its ${moves.length} stock line${moves.length === 1 ? '' : 's'} go to the Recycle Bin (kept ${BIN_DAYS} days).`,
      'Delete',
      () => {
        if (!user) return;
        deleteStockItems(user.uid, [item.id]).catch((error) =>
          showMessage('Not deleted', `The item could not be deleted. Check the internet and try again.\n\n${error?.message ?? error}`)
        );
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
                  ['📥 Stock in from a bill', 'Read a bill (PDF, camera or gallery): its items go into stock', () => setShowBillIn(true)],
                  ['📝 Many items at once', 'Type one name per line (with a count if you like)', () => setShowAddMany(true)],
                  ['📄 From my old invoices', 'Item names from your old bills', () => setShowImport(true)],
                  ['📁 New group', 'A group of your own, e.g. Pumps or Tools', () => openGroupName()],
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
      {showBillIn && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setShowBillIn(false)}>
          <View style={[styles.chooserOverlay, { backgroundColor: colors.modalOverlay }]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setShowBillIn(false)} accessibilityLabel="Close" />
            <View style={[styles.chooser, { backgroundColor: colors.surface }]}>
              <Text style={[styles.chooserTitle, { color: colors.text }]}>Stock in from a bill</Text>
              <Text style={[styles.chooserSub, { color: colors.textSecondary, marginBottom: 12 }]}>
                {"The items on the bill go into stock; you check them first. Nothing is written in a vendor's account (for that, use Vendors → the vendor → Purchase)."}
              </Text>
              <BillReadButtons
                needItems
                onRead={(bill, from) => {
                  setShowBillIn(false);
                  setBillForStock({ bill, fromPhoto: from === 'photo' });
                }}
              />
            </View>
          </View>
        </Modal>
      )}
      {billForStock && (
        <BillPdfModal
          mode="stock"
          bill={billForStock.bill}
          fromPhoto={billForStock.fromPhoto}
          stockItems={items}
          onClose={() => setBillForStock(null)}
          onApply={applyStockBill}
        />
      )}
      {groupName && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setGroupName(null)}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={[styles.chooserOverlay, { backgroundColor: colors.modalOverlay }]}
          >
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setGroupName(null)} accessibilityLabel="Close" />
            <View style={[styles.chooser, { backgroundColor: colors.surface }]}>
              <Text style={[styles.chooserTitle, { color: colors.text }]}>
                {groupName.from ? `Rename "${groupName.from}"` : 'New group'}
              </Text>
              <Text style={[styles.chooserSub, { color: colors.textSecondary }]}>
                {groupName.from
                  ? 'Its items move with it.'
                  : "e.g. Pumps, Bearings, Tools. Put items in it from an item's Edit, or tick items and use 📁 Move to group."}
              </Text>
              <TextInput
                autoFocus
                style={[styles.search, { backgroundColor: colors.card, borderColor: colors.primary, color: colors.text, marginBottom: 0 }]}
                placeholder="Group name"
                placeholderTextColor="#999"
                value={groupText}
                onChangeText={setGroupText}
                onSubmitEditing={submitGroupName}
                maxLength={MAX_GROUP_NAME}
                returnKeyType="done"
                accessibilityLabel="Group name"
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: colors.surfaceSecondary }]}
                  onPress={() => setGroupName(null)}
                >
                  <Text style={[styles.actionBtnText, { color: colors.text }]}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.actionBtn, { backgroundColor: colors.primary }]} onPress={submitGroupName}>
                  <Text style={styles.actionBtnText}>{groupName.from ? 'Rename' : 'Add group'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
      {showCounterSale && user && <CounterSaleModal userId={user.uid} onClose={() => setShowCounterSale(false)} />}
      {showAddMany && user && (
        <AddManyItemsModal
          groups={groups}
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
          groups={groups}
          onClose={() => setShowMoveGroup(false)}
          onPick={(group) => {
            setItemsGroup(checkedItems, group);
            setShowMoveGroup(false);
            endSelect();
          }}
        />
      )}
      {check && user && (
        <StockCheckModal
          userId={user.uid}
          items={items}
          preset={check === 'choose' ? undefined : check}
          onClose={() => setCheck(null)}
          onSaved={check !== 'choose' && check.fromSelection ? endSelect : undefined}
        />
      )}
      {form && user && (
        <ItemFormModal
          visible
          item={form.item}
          allItems={items}
          defaultGroup={ownGroup ?? undefined}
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

  const itemView =
    selectedItem && user ? (
      <ItemDetailsView
        item={selectedItem}
        userId={user.uid}
        onBack={() => setSelectedId(null)}
        onEdit={(moves) => setForm({ item: selectedItem, moves })}
      />
    ) : null;

  if (showReports && user) {
    // An item opened from a report shows over it: the report keeps its tab, month and typed amounts
    return (
      <>
        <View style={{ flex: 1, display: itemView ? 'none' : 'flex' }}>
          {loaded ? (
            <StockReportsView
              userId={user.uid}
              items={items}
              onBack={closeReports}
              onOpenItem={setSelectedId}
              onCount={(title, itemIds) => setCheck({ title, itemIds })}
            />
          ) : (
            <View style={[styles.container, { backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' }]}>
              <Text style={{ color: colors.textSecondary }}>Loading stock…</Text>
            </View>
          )}
        </View>
        {itemView}
        {windows}
      </>
    );
  }

  if (itemView) {
    return (
      <>
        {itemView}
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
    const meta = [item.rack && `Rack ${item.rack}`, normalizeGroup(item.group), item.brand, item.partNo, item.size].filter(Boolean).join(' · ');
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
              <Text style={[styles.qty, { color: qtyColor }]}>{formatStock(item.stock, item)}</Text>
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
              <View style={styles.toolRow}>
                {(
                  [
                    ['🧾 Counter sale', () => setShowCounterSale(true)],
                    ['🔢 Stock check', () => setCheck('choose')],
                    ['📊 Reports', () => setShowReports(true)],
                  ] as [string, () => void][]
                ).map(([label, onPress]) => (
                  <TouchableOpacity
                    key={label}
                    style={[styles.toolButton, { backgroundColor: colors.primarySoft, borderColor: colors.primaryTint }]}
                    onPress={onPress}
                  >
                    <Text style={[styles.toolButtonText, { color: colors.primary }]} numberOfLines={1} adjustsFontSizeToFit>
                      {label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            <View>
              <TextInput
                style={[
                  styles.search,
                  { backgroundColor: colors.card, borderColor: colors.border, color: colors.text, paddingRight: 48 },
                ]}
                placeholder="🔍 Search name, part no., size or rack…"
                placeholderTextColor="#999"
                value={search}
                onChangeText={(text) => {
                  setSearch(text);
                  setVoiceSearch(false);
                }}
              />
              <MicButton
                mode="search"
                title="Say the item"
                hint="e.g. half inch R2 hose, aadha inch elbow"
                hints={items.map((i) => i.name)}
                accessibilityLabel="Search stock by voice"
                onText={(text) => {
                  setSearch(stockSearchWords(text).join(' '));
                  setVoiceSearch(true);
                }}
                style={[micInBox, { top: 3 }]}
              />
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {chip(ALL, `All ${items.length}`, groupFilter === ALL)}
              {summary.attentionCount > 0 &&
                chip(ATTENTION, `Low / check ${summary.attentionCount}`, groupFilter === ATTENTION, true)}
              {groupCounts.map(({ group, count }) => chip(group, `${group} ${count}`, groupFilter === group))}
              {!selectMode && (
                <TouchableOpacity
                  onPress={() => openGroupName()}
                  accessibilityLabel="Add a group"
                  style={[styles.chip, { backgroundColor: colors.card, borderColor: colors.primary, borderStyle: 'dashed' }]}
                >
                  <Text style={[styles.chipText, { color: colors.primary, fontWeight: '700' }]}>＋ Group</Text>
                </TouchableOpacity>
              )}
            </ScrollView>

            {ownGroup && !selectMode && (
              <View style={[styles.groupBar, { backgroundColor: colors.primarySoft, borderColor: colors.primaryTint }]}>
                <Text style={{ flex: 1, fontSize: 12.5, color: colors.text }} numberOfLines={1}>
                  {`📁 Your group · ${ownGroupCount} item${ownGroupCount === 1 ? '' : 's'}`}
                </Text>
                <TouchableOpacity onPress={() => openGroupName(ownGroup)} style={styles.groupBarButton}>
                  <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 12.5 }}>✏️ Rename</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => askDeleteGroup(ownGroup)} style={styles.groupBarButton}>
                  <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 12.5 }}>🗑 Delete group</Text>
                </TouchableOpacity>
              </View>
            )}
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
            !loaded ? undefined : ownGroup && !ownGroupCount ? (
              <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 4 }]}>
                <Text style={[styles.emptyTitle, { color: colors.text }]}>{`No items in ${ownGroup} yet`}</Text>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {'Add a new item here, or tap ☑ Select, tick items in another group and use 📁 Move to group.'}
                </Text>
                {!selectMode && (
                  <TouchableOpacity
                    style={[styles.bigButton, { backgroundColor: colors.primary }]}
                    onPress={() => setForm({ item: null, moves: [] })}
                  >
                    <Text style={styles.bigButtonText}>{`+ Add an item to ${ownGroup}`}</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : (
              <Text style={[styles.noMatch, { color: colors.textSecondary }]}>
                {groupFilter === ATTENTION ? 'Nothing is low on stock.' : 'No items match your search.'}
              </Text>
            )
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
              ['🔢 Update stock', openBulkCount, colors.secondary],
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
  groupBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 10,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 2,
    marginTop: -4,
    marginBottom: 10,
  },
  groupBarButton: { paddingHorizontal: 8, paddingVertical: 8 },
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
  toolRow: { flexDirection: 'row', gap: 6, marginBottom: 10 },
  toolButton: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 4, alignItems: 'center' },
  toolButtonText: { fontWeight: '700', fontSize: 12.5 },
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
