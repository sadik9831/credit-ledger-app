import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { formatDate, formatDateInputAsTyping, formatDateToDMY, parseDateInput } from '../../utils/dateFilters';
import { countPackOf, countUnitLabel, formatStock, matchesStockSearch, parseNumber, round3, type StockItem } from '../../utils/stock';
import { checkedSummary, stockCheckPlaces } from '../../utils/stockReports';
import { saveStockCounts } from '../../utils/stockWrites';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

interface Props {
  userId: string;
  /** Every stock item (live: the "App" figures follow sales made meanwhile) */
  items: StockItem[];
  /** Count these at once (ticked items, items below zero) instead of choosing a rack or group */
  preset?: { title: string; itemIds: string[] };
  onClose: () => void;
  /** After the counts are saved */
  onSaved?: () => void;
}

interface Place {
  title: string;
  itemIds: string[];
}

/**
 * Stock check: pick a rack (or a group, or the items below zero), count what is on the shelf and
 * type it. A count that differs from the app becomes one "Stock check" line, so the history
 * still adds up; every counted item remembers the day it was checked.
 */
export function StockCheckModal({ userId, items, preset, onClose, onSaved }: Props) {
  const { colors } = useTheme();
  const [place, setPlace] = useState<Place | null>(preset ? { title: preset.title, itemIds: preset.itemIds } : null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [date, setDate] = useState(formatDateToDMY());
  const [search, setSearch] = useState('');

  const byId = new Map(items.map((i) => [i.id, i]));
  /** A typed count in the item's own unit: oils / greases are typed in cans / buckets (9.5 = an open can) */
  const countedOf = (item: StockItem, text: string) => round3(parseNumber(text) * (countPackOf(item)?.qty ?? 1));

  // Items of the chosen place that still exist (one may have been deleted on another phone)
  const placeItems = place ? place.itemIds.map((id) => byId.get(id)).filter((i): i is StockItem => !!i && !i.isService) : [];
  const typed = placeItems.map((item) => ({ item, text: (counts[item.id] ?? '').trim() })).filter(({ text }) => text !== '');
  const bad = typed.find(({ text }) => !(parseNumber(text) >= 0));
  const differences = typed.filter(({ item, text }) => parseNumber(text) >= 0 && countedOf(item, text) !== round3(Number(item.stock) || 0));
  const shown = search.trim() ? placeItems.filter((i) => matchesStockSearch(i, search)) : placeItems;

  const leavePlace = (then: () => void) => {
    if (!typed.length) {
      then();
      return;
    }
    confirmAction(
      'Leave without saving?',
      `${typed.length} count${typed.length === 1 ? '' : 's'} typed here will be lost.`,
      'Leave',
      then,
      true
    );
  };
  const backToChoice = () =>
    leavePlace(() => {
      setCounts({});
      setSearch('');
      setPlace(null);
    });
  const close = () => (place ? leavePlace(onClose) : onClose());
  const back = () => (place && !preset ? backToChoice() : close());

  const save = () => {
    if (bad) {
      showMessage('Check the number', `"${bad.text}" for ${bad.item.name} should be a number like 12 or 4.5.`);
      return;
    }
    if (!typed.length) {
      showMessage('Nothing typed', 'Type the count for at least one item.');
      return;
    }
    const when = parseDateInput(date);
    if (!when) {
      showMessage('Check the date', 'Enter the date as DD/MM/YYYY.');
      return;
    }
    const changed = saveStockCounts(
      userId,
      typed.map(({ item, text }) => ({ item, counted: countedOf(item, text) })),
      when
    );
    const matched = typed.length - changed;
    showMessage(
      'Stock check saved',
      `${typed.length} item${typed.length === 1 ? '' : 's'} counted: ${matched} matched` +
        (changed ? `, ${changed} fixed. Each fix is in the item's history as "Stock check".` : '.')
    );
    setCounts({});
    setSearch('');
    onSaved?.();
    if (preset) onClose();
    else setPlace(null);
  };

  const checkedText = (list: StockItem[]) => {
    const { checked, oldestMs } = checkedSummary(list);
    if (!checked) return 'not checked yet';
    if (checked < list.length) return `${checked} of ${list.length} checked`;
    return `checked ${formatDate(oldestMs)}`;
  };

  const placeRow = (key: string, title: string, list: StockItem[], warn = false) => (
    <TouchableOpacity
      key={key}
      onPress={() => setPlace({ title, itemIds: list.map((i) => i.id) })}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 11,
        marginBottom: 8,
        backgroundColor: warn ? colors.dangerBg : colors.card,
        borderColor: warn ? colors.dangerBorder : colors.border,
      }}
      accessibilityRole="button"
    >
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14.5, fontWeight: '700', color: warn ? colors.danger : colors.text }}>{title}</Text>
        <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 1 }}>
          {list.length} item{list.length === 1 ? '' : 's'} · {checkedText(list)}
        </Text>
      </View>
      <Text style={{ fontSize: 18, color: colors.textSecondary }}>›</Text>
    </TouchableOpacity>
  );

  const sectionTitle = (text: string) => (
    <Text style={{ fontSize: 11.5, fontWeight: '800', letterSpacing: 0.6, color: colors.textSecondary, marginTop: 8, marginBottom: 6 }}>
      {text}
    </Text>
  );

  let body;
  if (!place) {
    const places = stockCheckPlaces(items);
    body = (
      <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
        {places.belowZero.length > 0 && placeRow('below-zero', '⚠️ Below zero (CHECK)', places.belowZero, true)}
        {sectionTitle('RACKS')}
        {places.racks.length ? (
          <>
            {places.racks.map((p) => placeRow(p.key, p.label, p.items))}
            {places.noRack.length > 0 && placeRow('no-rack', 'No rack', places.noRack)}
          </>
        ) : (
          <View style={[s.note, { backgroundColor: colors.surfaceSecondary }]}>
            <Text style={[s.noteText, { color: colors.textSecondary }]}>
              No racks yet. To count rack by rack, set the Rack on your items (✏️ Edit → More details → Rack). Until then,
              count by group.
            </Text>
          </View>
        )}
        {sectionTitle('GROUPS')}
        {places.groups.map((p) => placeRow(p.key, p.label, p.items))}
        {places.all.length > 0 && placeRow('all', 'All items', places.all)}
      </ScrollView>
    );
  } else {
    const done = placeItems.length ? typed.length / placeItems.length : 0;
    body = (
      <>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
          <Text style={{ fontSize: 12.5, color: colors.textSecondary }}>
            {typed.length} of {placeItems.length} counted
          </Text>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: differences.length ? colors.accent : colors.secondary }}>
            {differences.length ? `${differences.length} difference${differences.length === 1 ? '' : 's'}` : typed.length ? 'all match' : ''}
          </Text>
        </View>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surfaceSecondary, overflow: 'hidden', marginBottom: 10 }}>
          <View style={{ height: 6, width: `${Math.round(done * 100)}%`, backgroundColor: colors.primary }} />
        </View>
        {placeItems.length > 12 && (
          <TextInput
            style={[s.input, { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text, marginBottom: 8 }]}
            placeholder="🔍 Find an item…"
            placeholderTextColor="#999"
            value={search}
            onChangeText={setSearch}
          />
        )}
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {placeItems.length === 0 && (
            <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 20 }}>Nothing to count here.</Text>
          )}
          {shown.map((item, index) => {
            const text = counts[item.id] ?? '';
            const n = parseNumber(text);
            const valid = text.trim() !== '' && n >= 0;
            const diff = valid ? round3(countedOf(item, text) - (Number(item.stock) || 0)) : 0;
            return (
              <View
                key={item.id}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderTopWidth: index ? 1 : 0, borderTopColor: colors.border }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text }} numberOfLines={2}>
                    {item.name}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 1 }}>
                    App: {formatStock(item.stock, item)}
                    {valid ? (
                      diff ? (
                        <Text style={{ color: colors.accent, fontWeight: '700' }}>{`  ${formatStock(diff, item, { sign: true })}`}</Text>
                      ) : (
                        <Text style={{ color: colors.secondary, fontWeight: '700' }}>{'  ✓ matches'}</Text>
                      )
                    ) : null}
                  </Text>
                </View>
                <TextInput
                  style={{
                    width: 84,
                    borderWidth: 1,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    textAlign: 'right',
                    fontSize: 15,
                    backgroundColor: colors.inputBg,
                    borderColor: text.trim() ? colors.primary : colors.border,
                    color: colors.text,
                  }}
                  placeholder={countUnitLabel(item)}
                  placeholderTextColor="#999"
                  keyboardType="decimal-pad"
                  value={text}
                  onChangeText={(value) => setCounts((c) => ({ ...c, [item.id]: value }))}
                  accessibilityLabel={`Count of ${item.name}`}
                />
              </View>
            );
          })}
        </ScrollView>
        <View style={[s.row, { alignItems: 'center', marginTop: 10 }]}>
          <Text style={{ color: colors.textSecondary, fontSize: 12, flex: 1 }}>
            {placeItems.some((item) => countPackOf(item)) ? 'Oils and greases: type cans / buckets (half: 0.5).' : 'Empty boxes are left as they are.'}
          </Text>
          <Text style={{ color: colors.textSecondary, fontSize: 12.5 }}>Counted on</Text>
          <TextInput
            style={[s.input, { marginBottom: 0, width: 118, backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text }]}
            keyboardType="number-pad"
            placeholder="DD/MM/YYYY"
            placeholderTextColor="#999"
            value={date}
            onChangeText={(value) => setDate(formatDateInputAsTyping(value))}
          />
        </View>
        <View style={s.buttons}>
          <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={back}>
            <Text style={[s.buttonText, { color: colors.text }]}>{preset ? 'Cancel' : '‹ Back'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[s.button, { backgroundColor: colors.primary }]} onPress={save}>
            <Text style={[s.buttonText, { color: '#fff' }]}>
              Save check{differences.length ? ` (${differences.length} change${differences.length === 1 ? '' : 's'})` : ''}
            </Text>
          </TouchableOpacity>
        </View>
      </>
    );
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={back}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={close} accessibilityLabel="Close" />
        <SheetContent style={{ height: '92%' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <Text style={[s.modalTitle, { color: colors.text, flex: 1 }]} numberOfLines={1}>
              {place ? `🔢 ${place.title}` : '🔢 Stock check'}
            </Text>
            <TouchableOpacity onPress={close} accessibilityLabel="Close">
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.textSecondary }}>Close</Text>
            </TouchableOpacity>
          </View>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
            {place
              ? 'Count what is on the shelf and type it. A different count is fixed and noted as "Stock check" in the item history.'
              : 'Pick what to count today: one rack, one group, or the items below zero.'}
          </Text>
          {body}
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
