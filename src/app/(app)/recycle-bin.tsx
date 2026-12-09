import { useContext, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { collection, onSnapshot, query, where } from '../../firebase/firestore';
import { db } from '../../firebaseConfig';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { formatDateTime } from '../../utils/dateFilters';
import { toMillis } from '../../utils/contactMatching';
import {
  BIN_DAYS,
  RECYCLE_BIN,
  binDaysLeft,
  deleteFromBinForever,
  restoreFromBin,
  type BinEntry,
  type BinKind,
} from '../../utils/recycleBin';

const ICONS: Record<BinKind, string> = {
  customer_entry: '🧾',
  vendor_entry: '🧾',
  customer: '👤',
  customers: '👥',
  vendor: '🏢',
  quick_payment: '💰',
  stock_item: '📦',
  stock_items: '📦',
  stock_line: '📦',
  counter_sale: '🛒',
  invoice: '🧾',
};

const WHERE: Record<BinKind, string> = {
  customer_entry: 'Customer entry',
  vendor_entry: 'Vendor entry',
  customer: 'Customer',
  customers: 'Customers',
  vendor: 'Vendor',
  quick_payment: 'Quick payment',
  stock_item: 'Stock item',
  stock_items: 'Stock items',
  stock_line: 'Stock line',
  counter_sale: 'Counter sale',
  invoice: 'GST invoice (website)',
};

/**
 * Recycle Bin: what was deleted in the last BIN_DAYS days. ♻️ Restore puts it back as it was
 * (balances and stock update by themselves); Delete forever removes it for good.
 */
export default function RecycleBinScreen() {
  const { user } = useContext(AuthContext);
  const { colors } = useTheme();
  const [entries, setEntries] = useState<BinEntry[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    return onSnapshot(
      query(collection(db, RECYCLE_BIN), where('userId', '==', user.uid)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as BinEntry);
        list.sort((a, b) => toMillis(b.deletedAt) - toMillis(a.deletedAt));
        setEntries(list);
      },
      (error) => {
        console.error('Recycle bin listener error:', error);
        setEntries([]);
      }
    );
  }, [user]);

  const restore = (entry: BinEntry) => {
    if (!user) return;
    confirmAction('Restore?', `${entry.title}\n\nIt goes back where it was.`, 'Restore', async () => {
      setBusyId(entry.id);
      try {
        const result = await restoreFromBin(user.uid, entry);
        if (result.ok) showMessage('Restored ♻️', `${entry.title} is back. Balances and stock update in a few seconds.`);
        else showMessage('Not restored', result.message);
      } catch (error: any) {
        showMessage('Not restored', `Check the internet and try again.\n\n${error?.message ?? error}`);
      } finally {
        setBusyId(null);
      }
    });
  };

  const deleteForever = (entry: BinEntry) => {
    if (!user) return;
    confirmAction(
      'Delete forever?',
      `${entry.title}\n\nThis cannot be brought back again.`,
      'Delete forever',
      async () => {
        setBusyId(entry.id);
        try {
          await deleteFromBinForever(user.uid, entry);
        } catch (error: any) {
          showMessage('Not deleted', `Check the internet and try again.\n\n${error?.message ?? error}`);
        } finally {
          setBusyId(null);
        }
      },
      true
    );
  };

  const emptyBin = () => {
    if (!user || !entries?.length) return;
    const all = entries;
    confirmAction(
      'Empty the Recycle Bin?',
      `All ${all.length} deleted ${all.length === 1 ? 'thing is' : 'things are'} removed for good. This cannot be undone.`,
      'Empty bin',
      async () => {
        setBusyId('all');
        try {
          for (const entry of all) await deleteFromBinForever(user.uid, entry);
        } catch (error: any) {
          showMessage('Not emptied', `Check the internet and try again.\n\n${error?.message ?? error}`);
        } finally {
          setBusyId(null);
        }
      },
      true
    );
  };

  const header = (
    <View style={[styles.info, { backgroundColor: colors.primarySoft, borderColor: colors.border }]}>
      <Text style={[styles.infoTitle, { color: colors.text }]}>🗑️ Deleted things stay here for {BIN_DAYS} days</Text>
      <Text style={[styles.infoText, { color: colors.textSecondary }]}>
        ♻️ Restore puts a thing back as it was: its entries, bill photos and stock come back, and balances update by
        themselves. After {BIN_DAYS} days it is removed for good.
      </Text>
      {entries && entries.length > 0 ? (
        <TouchableOpacity
          style={[styles.emptyBtn, { borderColor: colors.dangerBorder, backgroundColor: colors.dangerBg }]}
          onPress={emptyBin}
          disabled={busyId !== null}
        >
          <Text style={[styles.emptyBtnText, { color: colors.danger }]}>Empty bin ({entries.length})</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );

  if (entries === null) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <FlatList
        data={entries}
        keyExtractor={(e) => e.id}
        ListHeaderComponent={header}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: colors.textSecondary }]}>The Recycle Bin is empty.</Text>
        }
        renderItem={({ item }) => {
          const daysLeft = binDaysLeft(item);
          const busy = busyId === item.id || busyId === 'all';
          return (
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.cardTop}>
                <Text style={styles.icon}>{ICONS[item.kind] ?? '🗑️'}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.kind, { color: colors.primary }]}>{WHERE[item.kind] ?? 'Deleted'}</Text>
                  <Text style={[styles.title, { color: colors.text }]}>{item.title}</Text>
                  {item.detail ? (
                    <Text style={[styles.detail, { color: colors.textSecondary }]} numberOfLines={3}>
                      {item.detail}
                    </Text>
                  ) : null}
                  <Text style={[styles.when, { color: colors.textSecondary }]}>
                    Deleted {formatDateTime(item.deletedAt)} ·{' '}
                    {daysLeft > 0 ? `removed in ${daysLeft} day${daysLeft === 1 ? '' : 's'}` : 'removed soon'}
                  </Text>
                </View>
              </View>
              {busy ? (
                <ActivityIndicator style={{ marginTop: 10 }} color={colors.primary} />
              ) : (
                <View style={styles.actions}>
                  <TouchableOpacity
                    style={[styles.restoreBtn, { backgroundColor: colors.primary }]}
                    onPress={() => restore(item)}
                    disabled={busyId !== null}
                  >
                    <Text style={styles.restoreText}>♻️ Restore</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.foreverBtn, { borderColor: colors.dangerBorder }]}
                    onPress={() => deleteForever(item)}
                    disabled={busyId !== null}
                  >
                    <Text style={[styles.foreverText, { color: colors.danger }]}>Delete forever</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 14, paddingBottom: 40, maxWidth: 720, width: '100%', alignSelf: 'center' },
  info: { borderWidth: 1, borderRadius: 12, padding: 14, marginBottom: 14 },
  infoTitle: { fontSize: 15, fontWeight: '800', marginBottom: 4 },
  infoText: { fontSize: 13, lineHeight: 19 },
  emptyBtn: { alignSelf: 'flex-start', marginTop: 10, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  emptyBtnText: { fontSize: 13, fontWeight: '700' },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 15 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 10 },
  cardTop: { flexDirection: 'row', gap: 10 },
  icon: { fontSize: 24, marginTop: 2 },
  kind: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  title: { fontSize: 16, fontWeight: '700', marginTop: 2 },
  detail: { fontSize: 13, marginTop: 2 },
  when: { fontSize: 12, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12 },
  restoreBtn: { flex: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
  restoreText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  foreverBtn: { flex: 1, borderWidth: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
  foreverText: { fontSize: 14, fontWeight: '700' },
});
