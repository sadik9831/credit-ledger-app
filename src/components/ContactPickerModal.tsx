import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  TextInput,
  Alert,
  Modal,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Contact as DeviceContact,
  ContactField,
  requestPermissionsAsync as requestContactsPermission,
} from 'expo-contacts';
import { collection, doc, writeBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { useTheme } from '../context/ThemeContext';
import { toTitleCase } from '../utils/textFormatting';
import { saveInBackground } from '../utils/offlineWrites';
import { BIN_DAYS, moveToBin, readBinRecord, type BinRecord } from '../utils/recycleBin';
import { normalizeName, normalizePhone, toMillis } from '../utils/contactMatching';

interface ExistingCustomer {
  id: string;
  name: string;
  phone?: string;
  createdAt?: any;
  source?: string;
}

interface PickableContact {
  key: string;
  name: string;
  phone: string;
  alreadyAdded: boolean;
}

interface ContactPickerModalProps {
  visible: boolean;
  onClose: () => void;
  userId?: string;
  customers: ExistingCustomer[];
  /** Customer ids that have at least one transaction — these are never removed by the bulk-import cleanup. */
  customerIdsWithTransactions: Set<string>;
  onImported?: (newIds: string[]) => void;
}

// Firestore batches are limited to 500 writes
const BATCH_SIZE = 450;

/**
 * Finds customers created by the old "Import All" button: they were written in a single
 * batch, so they share the exact same createdAt and have no `source` tag.
 * Manually added customers each get their own timestamp.
 */
function findBulkImportedCustomers(customers: ExistingCustomer[]): ExistingCustomer[] {
  const groups = new Map<number, ExistingCustomer[]>();
  for (const c of customers) {
    if (c.source) continue;
    const ms = toMillis(c.createdAt);
    if (!ms) continue;
    const list = groups.get(ms) ?? [];
    list.push(c);
    groups.set(ms, list);
  }
  let largest: ExistingCustomer[] = [];
  groups.forEach(list => {
    if (list.length >= 2 && list.length > largest.length) largest = list;
  });
  return largest;
}

export function ContactPickerModal({
  visible,
  onClose,
  userId,
  customers,
  customerIdsWithTransactions,
  onImported,
}: ContactPickerModalProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [contacts, setContacts] = useState<PickableContact[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');

  const bulkImported = findBulkImportedCustomers(customers);
  const removableBulk = bulkImported.filter(c => !customerIdsWithTransactions.has(c.id));

  const loadContacts = async () => {
    setLoading(true);
    setSelected(new Set());
    setSearch('');
    try {
      const { status } = await requestContactsPermission();
      if (status !== 'granted') {
        Alert.alert(
          'Permission Required',
          'Contacts permission is required. Please allow it in Settings → Apps → Credit Ledger → Permissions.'
        );
        onClose();
        return;
      }

      const data = await DeviceContact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES]);

      const existingNames = new Set(customers.map(c => normalizeName(c.name)));
      const existingPhones = new Set(customers.map(c => normalizePhone(c.phone)).filter(Boolean));
      const seen = new Set<string>();

      const list: PickableContact[] = [];
      for (const c of data) {
        const name = (c.fullName || '').trim();
        if (!name) continue;
        const phone = (c.phones?.[0]?.number || '').trim();
        // Skip exact duplicates within the phone's own contact list
        const dedupeKey = `${normalizeName(name)}|${normalizePhone(phone)}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const phoneKey = normalizePhone(phone);
        list.push({
          key: c.id || dedupeKey,
          name,
          phone,
          alreadyAdded: existingNames.has(normalizeName(name)) || (!!phoneKey && existingPhones.has(phoneKey)),
        });
      }
      list.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
      setContacts(list);
    } catch (error) {
      console.error('Error loading contacts:', error);
      Alert.alert('Error', 'Failed to load contacts. Please try again.');
      onClose();
    } finally {
      setLoading(false);
    }
  };

  const toggle = (key: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const query = search.trim().toLowerCase();
  const queryDigits = query.replace(/\D/g, '');
  const visibleContacts = query
    ? contacts.filter(
        c =>
          c.name.toLowerCase().includes(query) ||
          (queryDigits.length > 0 && c.phone.replace(/\D/g, '').includes(queryDigits))
      )
    : contacts;
  const selectableVisible = visibleContacts.filter(c => !c.alreadyAdded);
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every(c => selected.has(c.key));

  const toggleSelectAllVisible = () => {
    setSelected(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) selectableVisible.forEach(c => next.delete(c.key));
      else selectableVisible.forEach(c => next.add(c.key));
      return next;
    });
  };

  const handleClose = () => {
    setContacts([]);
    setSelected(new Set());
    setSearch('');
    onClose();
  };

  const addSelected = async () => {
    if (!userId) {
      Alert.alert('Not Signed In', 'Please sign in again to add customers.');
      return;
    }
    const chosen = contacts.filter(c => selected.has(c.key) && !c.alreadyAdded);
    if (chosen.length === 0) return;

    setSaving(true);
    try {
      const now = new Date();
      const newIds: string[] = [];
      // Not awaited: offline the customers are stored on the phone at once and uploaded later
      const commits: Promise<unknown>[] = [];
      for (let i = 0; i < chosen.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        chosen.slice(i, i + BATCH_SIZE).forEach(c => {
          const ref = doc(collection(db, 'customers'));
          newIds.push(ref.id);
          batch.set(ref, {
            userId,
            name: toTitleCase(c.name),
            phone: c.phone,
            place: '',
            isFavorite: false,
            source: 'contacts',
            currentBalance: 0,
            txnCount: 0,
            createdAt: now,
          });
        });
        commits.push(batch.commit());
      }
      saveInBackground(Promise.all(commits), 'customers');
      onImported?.(newIds);
      handleClose();
      Alert.alert('Customers Added', `${chosen.length} ${chosen.length === 1 ? 'contact' : 'contacts'} added to your customer directory.`);
    } catch (error) {
      console.error('Error adding contacts:', error);
      Alert.alert('Error', 'Failed to add the selected contacts. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const removeBulkImported = () => {
    const keptCount = bulkImported.length - removableBulk.length;
    const message =
      `Remove ${removableBulk.length} customers that were added by the earlier "Import All"?` +
      (keptCount > 0 ? `\n\n${keptCount} of them already have transactions and will be kept.` : '') +
      `\n\nThey stay in the Recycle Bin for ${BIN_DAYS} days.`;

    const doRemove = async () => {
      if (!userId) return;
      setSaving(true);
      try {
        // To the Recycle Bin as one entry (the customers' records as they are stored)
        const records = (await Promise.all(removableBulk.map(c => readBinRecord('customers', c.id)))).filter(
          (r): r is BinRecord => !!r
        );
        const removedNames = removableBulk.map(c => c.name);
        moveToBin(
          userId,
          {
            kind: 'customers',
            title: `${records.length} imported customers`,
            detail: removedNames.slice(0, 6).join(', ') + (removedNames.length > 6 ? ` and ${removedNames.length - 6} more` : ''),
          },
          records
        );
        const removedIds = new Set(removableBulk.map(c => c.id));
        // Those contacts are no longer "already added"
        const remaining = customers.filter(c => !removedIds.has(c.id));
        const names = new Set(remaining.map(c => normalizeName(c.name)));
        const phones = new Set(remaining.map(c => normalizePhone(c.phone)).filter(Boolean));
        setContacts(prev =>
          prev.map(c => {
            const pk = normalizePhone(c.phone);
            return { ...c, alreadyAdded: names.has(normalizeName(c.name)) || (!!pk && phones.has(pk)) };
          })
        );
        Alert.alert('Removed', `${removedIds.size} imported customers were removed.`);
      } catch (error) {
        console.error('Error removing imported customers:', error);
        Alert.alert('Error', 'Failed to remove imported customers. Please try again.');
      } finally {
        setSaving(false);
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(message)) doRemove();
      return;
    }
    Alert.alert('Remove Imported Customers', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: doRemove },
    ]);
  };

  const renderItem = ({ item }: { item: PickableContact }) => {
    const isChecked = selected.has(item.key);
    return (
      <TouchableOpacity
        style={[
          styles.row,
          { borderBottomColor: colors.border },
          isChecked && { backgroundColor: colors.primarySoft },
        ]}
        onPress={() => toggle(item.key)}
        disabled={item.alreadyAdded}
        activeOpacity={0.6}
      >
        <View
          style={[
            styles.checkbox,
            { borderColor: item.alreadyAdded ? colors.border : colors.primary },
            isChecked && { backgroundColor: colors.primary },
          ]}
        >
          {isChecked ? <Text style={styles.checkmark}>✓</Text> : null}
        </View>
        <View style={{ flex: 1 }}>
          <Text
            style={[styles.name, { color: item.alreadyAdded ? colors.textSecondary : colors.text }]}
            numberOfLines={1}
          >
            {item.name}
          </Text>
          <Text style={[styles.phone, { color: colors.textSecondary }]} numberOfLines={1}>
            {item.phone || 'No phone number'}
          </Text>
        </View>
        {item.alreadyAdded ? (
          <View style={[styles.addedPill, { backgroundColor: colors.surfaceSecondary }]}>
            <Text style={[styles.addedPillText, { color: colors.textSecondary }]}>Already added</Text>
          </View>
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onShow={loadContacts}
      onRequestClose={handleClose}
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : undefined}
    >
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: colors.primary, paddingTop: Math.max(insets.top, 16) + 8 }]}>
          <TouchableOpacity onPress={handleClose} style={styles.headerBtn} disabled={saving}>
            <Text style={styles.headerBtnText}>✕</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Select Contacts</Text>
            <Text style={styles.headerSubtitle}>
              {loading ? 'Loading…' : `${contacts.length} contacts • ${selected.size} selected`}
            </Text>
          </View>
        </View>

        {/* Cleanup banner for the earlier bulk import */}
        {removableBulk.length > 0 ? (
          <View
            style={[
              styles.cleanupBanner,
              { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder },
            ]}
          >
            <Text style={[styles.cleanupText, { color: colors.text }]}>
              {removableBulk.length} customers were added by the earlier “Import All”.
            </Text>
            <TouchableOpacity
              style={[styles.cleanupBtn, { backgroundColor: colors.danger }]}
              onPress={removeBulkImported}
              disabled={saving}
            >
              <Text style={styles.cleanupBtnText}>Remove them</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Search + select all */}
        <View style={styles.toolbar}>
          <TextInput
            style={[
              styles.search,
              { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
            ]}
            placeholder="🔍 Search name or number"
            placeholderTextColor="#999"
            value={search}
            onChangeText={setSearch}
          />
          <TouchableOpacity
            onPress={toggleSelectAllVisible}
            disabled={selectableVisible.length === 0}
            style={styles.selectAllBtn}
          >
            <Text style={[styles.selectAllText, { color: colors.primary }]}>
              {allVisibleSelected ? 'Clear' : 'Select all'}
            </Text>
          </TouchableOpacity>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            data={visibleContacts}
            keyExtractor={item => item.key}
            renderItem={renderItem}
            extraData={selected}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={20}
            windowSize={10}
            ListEmptyComponent={
              <View style={styles.center}>
                <Text style={{ color: colors.textSecondary }}>
                  {search ? 'No contacts match your search' : 'No contacts found on this device'}
                </Text>
              </View>
            }
          />
        )}

        {/* Footer action */}
        <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.surface, paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
          <TouchableOpacity
            style={[
              styles.addBtn,
              { backgroundColor: selected.size > 0 ? colors.secondary : colors.border },
            ]}
            onPress={addSelected}
            disabled={selected.size === 0 || saving}
          >
            {saving ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.addBtnText}>
                {selected.size > 0
                  ? `Add ${selected.size} to Customers`
                  : 'Select contacts to add'}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 14,
    paddingHorizontal: 12,
    gap: 8,
  },
  headerBtn: { padding: 8 },
  headerBtnText: { color: '#fff', fontSize: 20, fontWeight: '700' },
  headerTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  headerSubtitle: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 2 },
  cleanupBanner: {
    margin: 12,
    marginBottom: 0,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  cleanupText: { flex: 1, fontSize: 13 },
  cleanupBtn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8 },
  cleanupBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    gap: 8,
  },
  search: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  selectAllBtn: { paddingVertical: 10, paddingHorizontal: 6 },
  selectAllText: { fontWeight: '700', fontSize: 14 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkmark: { color: '#fff', fontWeight: '900', fontSize: 14 },
  name: { fontSize: 15, fontWeight: '600' },
  phone: { fontSize: 12, marginTop: 2 },
  addedPill: { paddingVertical: 3, paddingHorizontal: 8, borderRadius: 10 },
  addedPillText: { fontSize: 11, fontWeight: '600' },
  center: { padding: 40, alignItems: 'center', justifyContent: 'center' },
  footer: {
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  addBtn: {
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  addBtnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
