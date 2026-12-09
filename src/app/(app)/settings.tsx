import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  Modal,
  TextInput,
  Platform,
} from 'react-native';
import { useState, useContext } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { useTheme, ThemeMode } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { signOut, sendPasswordResetEmail } from '../../firebase/auth';
import { auth, db } from '../../firebaseConfig';
import { collection, query, where, getDocs } from '../../firebase/firestore';
import { router } from 'expo-router';
import { exportMultiSheetExcel, exportJSON } from '../../utils/pdfExport';
import {
  MOVE_LABELS,
  STOCK_ITEMS,
  STOCK_MOVES,
  formatStock,
  itemCost,
  sellUnitLabel,
  sortMovesOldestFirst,
  unitShort,
  type StockItem,
  type StockMove,
} from '../../utils/stock';
import { COUNTER_SALES } from '../../utils/stockWrites';
import { attachmentsSummary } from '../../utils/attachments';
import { formatDate, formatDateForFileName, formatDateTime } from '../../utils/dateFilters';
import * as Updates from 'expo-updates';
import Constants from 'expo-constants';

// Real app version (from app.json) and which over-the-air update is running
const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';
const UPDATE_LABEL =
  Updates.isEmbeddedLaunch || !Updates.createdAt
    ? 'built-in version'
    : `update of ${formatDateTime(Updates.createdAt)}`;

export default function SettingsScreen() {
  const { user } = useContext(AuthContext);
  const { mode, colors, isDark, setMode } = useTheme();
  const { profile, updateProfile } = useBusiness();

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showDbInfoModal, setShowDbInfoModal] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [profileForm, setProfileForm] = useState({
    businessName: profile.businessName || '',
    ownerName: profile.ownerName || '',
    phone: profile.phone || '',
    address: profile.address || '',
    upiId: profile.upiId || '',
    paymentNumber: profile.paymentNumber || '',
    gstNumber: profile.gstNumber || '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // Load all user collections for full database backup
  const fetchAllUserData = async () => {
    if (!user?.uid) throw new Error('User not authenticated');

    const own = (name: string) => getDocs(query(collection(db, name), where('userId', '==', user.uid)));
    const rows = (snap: Awaited<ReturnType<typeof own>>) => snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    const [custSnap, transSnap, vendSnap, vTransSnap, invSnap, quickSnap, itemSnap, moveSnap, counterSnap] = await Promise.all([
      own('customers'),
      own('transactions'),
      own('vendors'),
      own('vendor_transactions'),
      // GST invoices (website), quick payments, stock and counter sales: the backup has everything
      own('invoices'),
      own('quick_payments'),
      own(STOCK_ITEMS),
      own(STOCK_MOVES),
      own(COUNTER_SALES),
    ]);

    const customers: any[] = [];
    const customerMap: Record<string, string> = {};
    custSnap.forEach((d) => {
      const data = d.data();
      customers.push({ id: d.id, ...data });
      customerMap[d.id] = data.name || 'Customer';
    });

    const transactions: any[] = [];
    transSnap.forEach((d) => {
      transactions.push({ id: d.id, ...d.data() });
    });

    const vendors: any[] = [];
    const vendorMap: Record<string, string> = {};
    vendSnap.forEach((d) => {
      const data = d.data();
      vendors.push({ id: d.id, ...data });
      vendorMap[d.id] = data.name || 'Vendor';
    });

    const vendorTransactions: any[] = [];
    vTransSnap.forEach((d) => {
      vendorTransactions.push({ id: d.id, ...d.data() });
    });

    return {
      customers,
      customerMap,
      transactions,
      vendors,
      vendorMap,
      vendorTransactions,
      invoices: rows(invSnap),
      quickPayments: rows(quickSnap),
      stockItems: rows(itemSnap) as StockItem[],
      stockMoves: rows(moveSnap) as StockMove[],
      counterSales: rows(counterSnap),
    };
  };

  const handleExportExcelBackup = async () => {
    setBackingUp(true);
    try {
      const data = await fetchAllUserData();

      const customerRows = data.customers.map((c, idx) => [
        idx + 1,
        c.id,
        c.name || '—',
        c.phone || '—',
        c.place || '—',
        c.createdAt ? formatDate(c.createdAt) : '—',
      ]);

      const transRows = data.transactions.map((t, idx) => [
        idx + 1,
        formatDate(t.date || t.createdAt),
        t.customerName || data.customerMap[t.customerId] || 'Customer',
        t.invoiceNo || '—',
        (t.type || 'credit').toUpperCase(),
        t.amount || 0,
        t.description || '—',
        attachmentsSummary(t),
      ]);

      const vendorRows = data.vendors.map((v, idx) => [
        idx + 1,
        v.id,
        v.name || '—',
        v.phone || '—',
        v.place || '—',
        v.createdAt ? formatDate(v.createdAt) : '—',
      ]);

      const vTransRows = data.vendorTransactions.map((vt, idx) => [
        idx + 1,
        formatDate(vt.date || vt.createdAt),
        vt.vendorName || data.vendorMap[vt.vendorId] || 'Vendor',
        vt.invoiceNo || '—',
        (vt.type || 'debit').toUpperCase(),
        vt.amount || 0,
        vt.description || '—',
        attachmentsSummary(vt),
      ]);

      // "2026-12-05" → "05/12/2026"
      const dmy = (iso?: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso!.split('-').reverse().join('/') : iso || '—');

      const invoiceRows = [...data.invoices]
        .sort((a, b) => String(a.invoiceDate).localeCompare(String(b.invoiceDate)) || (Number(a.seq) || 0) - (Number(b.seq) || 0))
        .map((inv, idx) => [
          idx + 1,
          dmy(inv.invoiceDate),
          inv.invoiceNo || '—',
          inv.customerName || '—',
          inv.customerGstin || '—',
          (inv.items || []).map((it: any) => `${it.name} × ${it.qty}${it.unitLabel ? ` ${it.unitLabel}` : ''}`).join('; ') || '—',
          inv.amountAfterDiscount ?? inv.amountBeforeTax ?? 0,
          inv.totalTax ?? 0,
          inv.totalAfterTax ?? 0,
        ]);

      const itemsById = new Map(data.stockItems.map((i) => [i.id, i]));
      const stockItemRows = [...data.stockItems]
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { numeric: true, sensitivity: 'base' }))
        .map((i, idx) => [
          idx + 1,
          i.name || '—',
          i.group || '—',
          i.isService ? 'Service' : formatStock(i.stock, i),
          i.isService ? '' : Number(i.stock) || 0,
          unitShort(i.unit),
          i.isService ? '' : itemCost(i) || '',
          i.sellPrice || '',
          i.isService ? '' : sellUnitLabel(i),
          i.gstRate ?? 18,
          i.hsn || '',
          i.rack || '',
          i.minStock || '',
          i.brand || '',
          i.partNo || '',
          i.size || '',
        ]);

      const stockMoveRows = sortMovesOldestFirst(data.stockMoves).map((m, idx) => {
        const item = itemsById.get(m.itemId);
        return [
          idx + 1,
          formatDate(m.date || m.createdAt),
          item?.name || 'Deleted item',
          MOVE_LABELS[m.type] ?? m.type,
          Number(m.qty) || 0,
          unitShort(item?.unit),
          m.unitCost || m.unitPrice || '',
          m.refLabel || '',
          [m.reason, m.note].filter(Boolean).join(' · '),
        ];
      });

      const counterRows = [...data.counterSales]
        .sort((a, b) => String(a.day).localeCompare(String(b.day)))
        .map((c, idx) => [
          idx + 1,
          dmy(c.day),
          (c.items || []).map((l: any) => `${l.name} × ${l.quantity} ${l.unit || ''}`.trim()).join('; ') || '—',
          c.total || 0,
          c.paidBy === 'upi' ? 'UPI' : 'Cash',
        ]);

      const quickRows = data.quickPayments.map((q, idx) => [
        idx + 1,
        formatDate(q.date || q.createdAt),
        q.customerName || data.customerMap[q.customerId] || 'Customer',
        (q.type || 'payment').toUpperCase(),
        q.amount || 0,
        q.description || '—',
      ]);

      const profileRows = [
        ['Business Name', profile.businessName || '—'],
        ['Owner / Proprietor', profile.ownerName || '—'],
        ['Phone Number', profile.phone || '—'],
        ['UPI ID', profile.upiId || '—'],
        ['GST Number', profile.gstNumber || '—'],
        ['Business Address', profile.address || '—'],
        ['Account Email', user?.email || '—'],
        ['Total Customers', data.customers.length],
        ['Total Customer Transactions', data.transactions.length],
        ['Total Vendors', data.vendors.length],
        ['Total Vendor Transactions', data.vendorTransactions.length],
        ['Total GST Invoices', data.invoices.length],
        ['Total Quick Payments', data.quickPayments.length],
        ['Total Stock Items', data.stockItems.length],
        ['Total Stock History Lines', data.stockMoves.length],
        ['Total Counter Sales', data.counterSales.length],
        ['Backup Timestamp', formatDateTime()],
      ];

      const sheets = [
        {
          name: 'Customers',
          headers: ['#', 'Customer ID', 'Full Name', 'Phone', 'Place / Village', 'Created Date'],
          rows: customerRows,
        },
        {
          name: 'Customer Transactions',
          headers: ['#', 'Date', 'Customer Name', 'Invoice No', 'Type', 'Amount (INR)', 'Description', 'Has Attached Bill'],
          rows: transRows,
        },
        {
          name: 'Vendors',
          headers: ['#', 'Vendor ID', 'Supplier Name', 'Phone', 'City / Place', 'Created Date'],
          rows: vendorRows,
        },
        {
          name: 'Vendor Transactions',
          headers: ['#', 'Date', 'Vendor Name', 'Bill / Inv No', 'Type', 'Amount (INR)', 'Description', 'Has Attached Bill'],
          rows: vTransRows,
        },
        {
          name: 'GST Invoices',
          headers: ['#', 'Date', 'Invoice No', 'Customer', 'GSTIN', 'Items', 'Taxable (INR)', 'GST (INR)', 'Total (INR)'],
          rows: invoiceRows,
        },
        {
          name: 'Quick Payments',
          headers: ['#', 'Date', 'Customer Name', 'Type', 'Amount (INR)', 'Description'],
          rows: quickRows,
        },
        {
          name: 'Stock Items',
          headers: [
            '#', 'Item', 'Group', 'In Stock', 'Stock (own unit)', 'Unit', 'Buying Cost per Unit (before GST)',
            'Selling Price', 'Sold Per', 'GST %', 'HSN', 'Rack', 'Low Stock Alert (own unit)', 'Brand', 'Part No', 'Size',
          ],
          rows: stockItemRows,
        },
        {
          name: 'Stock History',
          headers: ['#', 'Date', 'Item', 'Type', 'Quantity (+ in / − out)', 'Unit', 'Price per Unit', 'Bill', 'Reason / Note'],
          rows: stockMoveRows,
        },
        {
          name: 'Counter Sales',
          headers: ['#', 'Day', 'Items', 'Total (INR)', 'Paid By'],
          rows: counterRows,
        },
        {
          name: 'Business Profile',
          headers: ['Property', 'Value'],
          rows: profileRows,
        },
      ];

      const cleanBackupDate = formatDateForFileName();
      await exportMultiSheetExcel(`Credit_Ledger_Full_Backup_${cleanBackupDate}`, sheets);
    } catch (err) {
      console.error('Backup error:', err);
      Alert.alert('Backup Error', 'Failed to generate Excel database backup.');
    } finally {
      setBackingUp(false);
    }
  };

  const handleExportJSONBackup = async () => {
    setBackingUp(true);
    try {
      const data = await fetchAllUserData();
      // Bill photos/PDFs live in their own collection; include them so the backup is complete
      const attachSnap = await getDocs(
        query(collection(db, 'attachments'), where('userId', '==', user?.uid ?? ''))
      );
      const attachments = attachSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const backupPayload = {
        metadata: {
          appName: 'Credit Ledger',
          version: APP_VERSION,
          exportedAt: new Date().toISOString(),
          userEmail: user?.email,
          userId: user?.uid,
        },
        businessProfile: profile,
        customers: data.customers,
        customerTransactions: data.transactions,
        vendors: data.vendors,
        vendorTransactions: data.vendorTransactions,
        gstInvoices: data.invoices,
        quickPayments: data.quickPayments,
        stockItems: data.stockItems,
        stockMoves: data.stockMoves,
        counterSales: data.counterSales,
        attachments,
      };

      const cleanBackupDate = formatDateForFileName();
      await exportJSON(`Credit_Ledger_Backup_${cleanBackupDate}`, backupPayload);
    } catch (err) {
      console.error('JSON backup error:', err);
      Alert.alert('Backup Error', 'Failed to generate JSON backup.');
    } finally {
      setBackingUp(false);
    }
  };

  const openProfileModal = () => {
    setProfileForm({
      businessName: profile.businessName || '',
      ownerName: profile.ownerName || '',
      phone: profile.phone || '',
      address: profile.address || '',
      upiId: profile.upiId || '',
      paymentNumber: profile.paymentNumber || '',
      gstNumber: profile.gstNumber || '',
    });
    setShowProfileModal(true);
  };

  const handleSaveProfile = async () => {
    if (!profileForm.businessName.trim()) {
      Alert.alert('Required', 'Please enter a business name');
      return;
    }

    setSavingProfile(true);
    try {
      await updateProfile(profileForm);
      setShowProfileModal(false);
      Alert.alert('Saved', 'Business profile updated successfully!');
    } catch (error) {
      console.error(error);
      Alert.alert('Error', 'Failed to save business profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleLogout = () => {
    const doLogout = async () => {
      try {
        await signOut(auth);
        router.replace('/login');
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'An error occurred';
        Alert.alert('Error', errorMessage);
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm('Are you sure you want to log out?')) {
        doLogout();
      }
    } else {
      Alert.alert('Logout', 'Are you sure you want to logout?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Logout', style: 'destructive', onPress: doLogout },
      ]);
    }
  };

  const handleChangePassword = async () => {
    if (!user?.email) {
      Alert.alert('Error', 'No user email found');
      return;
    }

    try {
      await sendPasswordResetEmail(auth, user.email);
      Alert.alert(
        'Password Reset Email Sent',
        `A password reset link has been dispatched to ${user.email}. Check your inbox or spam folder.`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to send reset email';
      Alert.alert('Error', msg);
    }
  };

  const handleCheckForUpdates = async () => {
    setCheckingUpdate(true);
    try {
      if (!Updates.isEnabled) {
        Alert.alert(
          'App Updates',
          'Over-the-Air (OTA) updates are active in standalone APK/AAB builds. When running the installed EAS build on your phone, tapping this checks EAS for new code and reloads instantly.'
        );
        return;
      }

      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        Alert.alert(
          'Update Found! 🚀',
          'A new version of Credit Ledger is available. Do you want to download and apply it now?',
          [
            { text: 'Later', style: 'cancel' },
            {
              text: 'Download & Restart',
              onPress: async () => {
                try {
                  await Updates.fetchUpdateAsync();
                  await Updates.reloadAsync();
                } catch (e: any) {
                  Alert.alert('Update Failed', e.message || 'Could not fetch update.');
                }
              },
            },
          ]
        );
      } else {
        Alert.alert('App Up to Date ✨', 'You are running the latest version of Credit Ledger.');
      }
    } catch (error: any) {
      Alert.alert('Update Check', error.message || 'Failed to check for updates.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleAboutApp = () => {
    Alert.alert(
      'About Credit Ledger',
      `Credit Ledger App v${APP_VERSION} (${UPDATE_LABEL})\n\n` +
        'A comprehensive digital Udhar Khata (Credit & Debit Ledger) designed for retail stores, merchants, and small businesses.\n\n' +
        '• Customer & Vendor Ledgers\n' +
        '• WhatsApp & SMS Payment Reminders\n' +
        '• PDF & CSV Statement Generation\n' +
        '• In-app Tax Invoice Creator\n' +
        '• Real-time Cloud Sync with Firebase\n\n' +
        'Crafted with React Native & Expo SDK 58'
    );
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      showsVerticalScrollIndicator={false}
    >
      {/* Profile Section */}
      <View
        style={[
          styles.profileSection,
          { backgroundColor: colors.card, borderBottomColor: colors.border },
        ]}
      >
        <View style={[styles.avatarContainer, { backgroundColor: colors.surfaceSecondary }]}>
          <Text style={styles.avatar}>🏪</Text>
        </View>
        <Text style={[styles.businessTitle, { color: colors.text }]}>
          {profile.businessName || 'My Business'}
        </Text>
        <Text style={[styles.email, { color: colors.textSecondary }]}>{user?.email}</Text>
        {profile.ownerName ? (
          <Text style={[styles.ownerName, { color: colors.primary }]}>
            Proprietor: {profile.ownerName}
          </Text>
        ) : null}
      </View>

      {/* Business Details Section */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
          Business Information
        </Text>

        <TouchableOpacity
          style={[
            styles.settingItem,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
          onPress={openProfileModal}
          activeOpacity={0.7}
        >
          <View style={[styles.settingIcon, { backgroundColor: colors.surfaceSecondary }]}>
            <Text style={{ fontSize: 20 }}>🏢</Text>
          </View>
          <View style={styles.settingContent}>
            <Text style={[styles.settingTitle, { color: colors.text }]}>Business Profile</Text>
            <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>
              {profile.phone
                ? `${profile.phone} ${profile.upiId ? `• UPI: ${profile.upiId}` : ''}`
                : 'Tap to configure business name, phone, address & UPI'}
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>Edit ›</Text>
        </TouchableOpacity>
      </View>

      {/* Theme / Appearance Section */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
          App Theme & Appearance
        </Text>

        <View
          style={[
            styles.themeCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
            <View style={[styles.settingIcon, { backgroundColor: colors.surfaceSecondary, marginRight: 10 }]}>
              <Text style={{ fontSize: 20 }}>{isDark ? '🌙' : '☀️'}</Text>
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>Color Theme</Text>
              <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>
                Current: {mode === 'system' ? 'System Default' : mode === 'dark' ? 'Dark Mode' : 'Light Mode'}
              </Text>
            </View>
          </View>

          {/* Segmented selector */}
          <View style={[styles.themeSegmentContainer, { backgroundColor: colors.surfaceSecondary }]}>
            {(['light', 'dark', 'system'] as ThemeMode[]).map((m) => {
              const isSelected = mode === m;
              return (
                <TouchableOpacity
                  key={m}
                  style={[
                    styles.themeSegmentBtn,
                    isSelected && { backgroundColor: colors.card, elevation: 1 },
                  ]}
                  onPress={() => setMode(m)}
                >
                  <Text
                    style={[
                      styles.themeSegmentText,
                      { color: isSelected ? colors.primary : colors.textSecondary },
                      isSelected && { fontWeight: '700' },
                    ]}
                  >
                    {m === 'light' ? '☀️ Light' : m === 'dark' ? '🌙 Dark' : '⚙️ System'}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </View>

      {/* Account Security */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
          Account & Security
        </Text>

        <TouchableOpacity
          style={[
            styles.settingItem,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
          onPress={handleChangePassword}
          activeOpacity={0.7}
        >
          <View style={[styles.settingIcon, { backgroundColor: colors.surfaceSecondary }]}>
            <Text style={{ fontSize: 20 }}>🔐</Text>
          </View>
          <View style={styles.settingContent}>
            <Text style={[styles.settingTitle, { color: colors.text }]}>Reset Password</Text>
            <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>
              Send password reset email to {user?.email}
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>
      </View>

      {/* Cloud Database & Data Backup */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
          Cloud Database & Data Backup
        </Text>

        <View
          style={[
            styles.backupCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          {/* Cloud Sync Status Pill */}
          <View style={styles.cloudBadgeRow}>
            <View style={styles.liveIndicator} />
            <Text style={[styles.cloudBadgeText, { color: colors.text }]}>
              Google Firestore Live Cloud Sync: Active
            </Text>
          </View>

          <Text style={[styles.backupDesc, { color: colors.textSecondary }]}>
            All your customer ledgers, vendor debts, itemized invoices, and bill receipts are continuously stored in Google Cloud Firestore. You can export complete offline backup copies at any time.
          </Text>

          <View style={styles.backupActions}>
            <TouchableOpacity
              style={[
                styles.backupBtn,
                { backgroundColor: '#107C41' },
                backingUp && { opacity: 0.6 },
              ]}
              onPress={handleExportExcelBackup}
              disabled={backingUp}
            >
              <Text style={styles.backupBtnText}>
                {backingUp ? '⏳ Creating Backup...' : '📊 Full Excel Backup (.xlsx)'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.backupBtn,
                { backgroundColor: colors.primary },
                backingUp && { opacity: 0.6 },
              ]}
              onPress={handleExportJSONBackup}
              disabled={backingUp}
            >
              <Text style={styles.backupBtnText}>
                {backingUp ? '⏳ Creating Backup...' : '💾 Full JSON Backup (.json)'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.dbInfoBtn,
                { borderColor: colors.border, backgroundColor: colors.surfaceSecondary },
              ]}
              onPress={() => setShowDbInfoModal(true)}
            >
              <Text style={[styles.dbInfoBtnText, { color: colors.text }]}>
                🔍 How Database & Storage Works
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* About & Support & OTA Updates */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>App Updates & Info</Text>

        {/* In-App OTA Update Button */}
        <TouchableOpacity
          style={[
            styles.settingItem,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
          onPress={handleCheckForUpdates}
          disabled={checkingUpdate}
          activeOpacity={0.7}
        >
          <View style={[styles.settingIcon, { backgroundColor: colors.primarySoft }]}>
            <Text style={{ fontSize: 20 }}>🔄</Text>
          </View>
          <View style={styles.settingContent}>
            <Text style={[styles.settingTitle, { color: colors.text }]}>Check for App Updates</Text>
            <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>
              {checkingUpdate ? 'Checking EAS server for new updates...' : 'Download latest features over-the-air'}
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>
            {checkingUpdate ? '⏳' : 'Check ›'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.settingItem,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
          onPress={handleAboutApp}
          activeOpacity={0.7}
        >
          <View style={[styles.settingIcon, { backgroundColor: colors.surfaceSecondary }]}>
            <Text style={{ fontSize: 20 }}>ℹ️</Text>
          </View>
          <View style={styles.settingContent}>
            <Text style={[styles.settingTitle, { color: colors.text }]}>About Credit Ledger</Text>
            <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>
              Version {APP_VERSION} &bull; {UPDATE_LABEL}
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>
      </View>

      {/* Logout Button */}
      <TouchableOpacity
        style={[
          styles.logoutButton,
          {
            backgroundColor: colors.dangerBg,
            borderColor: colors.dangerBorder,
          },
        ]}
        onPress={handleLogout}
      >
        <Text style={styles.logoutIcon}>🚪</Text>
        <Text style={[styles.logoutText, { color: colors.danger }]}>Sign Out of Account</Text>
      </TouchableOpacity>

      <View style={styles.spacing} />

      {/* Edit Business Profile Modal */}
      <Modal visible={showProfileModal} transparent animationType="slide" onRequestClose={() => setShowProfileModal(false)}>
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Edit Business Profile
            </Text>
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              These details appear on your printed invoices, PDF statements, and WhatsApp reminders.
            </Text>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 380 }}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Business / Store Name *</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. Bismillah General Store"
                value={profileForm.businessName}
                onChangeText={(text) => setProfileForm({ ...profileForm, businessName: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Proprietor / Owner Name</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. Sadik"
                value={profileForm.ownerName}
                onChangeText={(text) => setProfileForm({ ...profileForm, ownerName: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Business Phone</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. 9876543210"
                keyboardType="phone-pad"
                value={profileForm.phone}
                onChangeText={(text) => setProfileForm({ ...profileForm, phone: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Store / Business Address</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. Shop #12, Market Road"
                value={profileForm.address}
                onChangeText={(text) => setProfileForm({ ...profileForm, address: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>UPI ID for Payments</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. business@upi"
                value={profileForm.upiId}
                onChangeText={(text) => setProfileForm({ ...profileForm, upiId: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                PhonePe / Google Pay Number (in WhatsApp reminders)
              </Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. 9876543210"
                value={profileForm.paymentNumber}
                onChangeText={(text) => setProfileForm({ ...profileForm, paymentNumber: text })}
                keyboardType="phone-pad"
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>GST Number (Optional)</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="e.g. 29ABCDE1234F1Z5"
                value={profileForm.gstNumber}
                onChangeText={(text) => setProfileForm({ ...profileForm, gstNumber: text })}
                placeholderTextColor="#999"
              />
            </ScrollView>

            <View style={styles.buttonGroup}>
              <TouchableOpacity
                style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => setShowProfileModal(false)}
              >
                <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.submitButton,
                  { backgroundColor: colors.primary },
                  savingProfile && { opacity: 0.6 },
                ]}
                onPress={handleSaveProfile}
                disabled={savingProfile}
              >
                <Text style={styles.submitButtonText}>
                  {savingProfile ? 'Saving...' : 'Save Profile'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Database Architecture & Storage Explainer Modal */}
      <Modal visible={showDbInfoModal} transparent animationType="slide" onRequestClose={() => setShowDbInfoModal(false)}>
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface, maxHeight: '85%' }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                🗄️ Database & Cloud Storage
              </Text>
              <TouchableOpacity onPress={() => setShowDbInfoModal(false)}>
                <Text style={{ fontSize: 22, color: colors.textSecondary }}>✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={[styles.infoSectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.infoSectionHeader, { color: colors.primary }]}>
                  1. How Your Data Is Stored
                </Text>
                <Text style={[styles.infoSectionText, { color: colors.textSecondary }]}>
                  Your app uses <Text style={{ fontWeight: 'bold', color: colors.text }}>Google Cloud Firestore</Text>, an enterprise-grade NoSQL cloud database hosted on Google Cloud infrastructure.
                </Text>
                <Text style={[styles.infoSectionBullet, { color: colors.text }]}>
                  • <Text style={{ fontWeight: 'bold' }}>customers</Text>: Stores customer names, phone numbers, and villages.
                </Text>
                <Text style={[styles.infoSectionBullet, { color: colors.text }]}>
                  • <Text style={{ fontWeight: 'bold' }}>transactions</Text>: Stores credit given, payments received, itemized invoices, and bill photo attachments.
                </Text>
                <Text style={[styles.infoSectionBullet, { color: colors.text }]}>
                  • <Text style={{ fontWeight: 'bold' }}>vendors</Text>: Stores supplier names, contacts, and balances.
                </Text>
                <Text style={[styles.infoSectionBullet, { color: colors.text }]}>
                  • <Text style={{ fontWeight: 'bold' }}>vendor_transactions</Text>: Stores purchase bills from suppliers and payment proofs.
                </Text>
                <Text style={[styles.infoSectionBullet, { color: colors.text }]}>
                  • <Text style={{ fontWeight: 'bold' }}>business_profiles</Text>: Stores your shop name, address, UPI ID, and GST info.
                </Text>
              </View>

              <View style={[styles.infoSectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.infoSectionHeader, { color: colors.primary }]}>
                  2. Privacy & User Security
                </Text>
                <Text style={[styles.infoSectionText, { color: colors.textSecondary }]}>
                  Every single document is partitioned with your unique account ID:
                  {'\n'}
                  <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: colors.primary, fontSize: 11 }}>
                    userId: {user?.uid || 'authenticated-user-id'}
                  </Text>
                  {'\n'}
                  Strict database rules ensure that no other user can access, query, or modify your ledger.
                </Text>
              </View>

              <View style={[styles.infoSectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.infoSectionHeader, { color: colors.primary }]}>
                  3. Bill Photos & Receipt Storage
                </Text>
                <Text style={[styles.infoSectionText, { color: colors.textSecondary }]}>
                  Captured camera photos and receipt PDFs are compressed and stored securely within the transaction document in base64 format. They never expire and sync across all your mobile devices.
                </Text>
              </View>

              <View style={[styles.infoSectionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.infoSectionHeader, { color: colors.primary }]}>
                  4. Automated Cloud Backup & Recovery
                </Text>
                <Text style={[styles.infoSectionText, { color: colors.textSecondary }]}>
                  • <Text style={{ fontWeight: 'bold', color: colors.text }}>Zero Data Loss</Text>: If your phone is lost, stolen, damaged, or replaced, simply install the app on your new phone and sign in with <Text style={{ fontWeight: 'bold', color: colors.primary }}>{user?.email}</Text>. 100% of your records immediately restore.
                  {'\n\n'}
                  • <Text style={{ fontWeight: 'bold', color: colors.text }}>Manual Offline Backup</Text>: Tap &quot;Full Excel Backup&quot; anytime to download a multi-sheet spreadsheet containing your entire business ledger (customers, vendors, GST invoices, stock and counter sales) to your device or Google Drive.
                  {'\n\n'}
                  • <Text style={{ fontWeight: 'bold', color: colors.text }}>Deleted things go to the Recycle Bin</Text> (menu → 🗑️ Recycle Bin) for 30 days and can be restored from there; after that they are removed for good. Still save a backup once a week.
                </Text>
              </View>

              <TouchableOpacity
                style={[styles.submitButton, { backgroundColor: colors.primary, marginTop: 12 }]}
                onPress={() => setShowDbInfoModal(false)}
              >
                <Text style={styles.submitButtonText}>Close</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  profileSection: {
    alignItems: 'center',
    paddingVertical: 24,
    marginBottom: 16,
    borderBottomWidth: 1,
  },
  avatarContainer: {
    width: 80,
    height: 80,
    borderRadius: 40,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  avatar: {
    fontSize: 40,
  },
  businessTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  email: {
    fontSize: 14,
    marginBottom: 4,
  },
  ownerName: {
    fontSize: 13,
    fontWeight: '600',
  },
  section: {
    paddingHorizontal: 16,
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  settingItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  settingIcon: {
    width: 42,
    height: 42,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  settingContent: {
    flex: 1,
  },
  settingTitle: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  settingSubtitle: {
    fontSize: 12,
  },
  arrow: {
    fontSize: 14,
    fontWeight: '600',
  },
  themeCard: {
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  themeSegmentContainer: {
    flexDirection: 'row',
    borderRadius: 8,
    padding: 3,
  },
  themeSegmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 6,
    alignItems: 'center',
  },
  themeSegmentText: {
    fontSize: 12,
  },
  logoutButton: {
    marginHorizontal: 16,
    marginVertical: 16,
    paddingVertical: 14,
    borderRadius: 10,
    borderWidth: 1.5,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  logoutIcon: {
    fontSize: 18,
  },
  logoutText: {
    fontSize: 15,
    fontWeight: '600',
  },
  spacing: {
    height: 30,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalContent: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 30,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  modalSubtitle: {
    fontSize: 12,
    marginBottom: 16,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  input: {
    borderWidth: 1,
    padding: 12,
    marginBottom: 12,
    borderRadius: 8,
    fontSize: 14,
  },
  buttonGroup: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  cancelButtonText: {
    fontWeight: '600',
    fontSize: 14,
  },
  submitButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  submitButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 14,
  },
  backupCard: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  cloudBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  liveIndicator: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#10B981',
    marginRight: 8,
  },
  cloudBadgeText: {
    fontSize: 13,
    fontWeight: '700',
  },
  backupDesc: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 14,
  },
  backupActions: {
    gap: 8,
  },
  backupBtn: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
  },
  backupBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  dbInfoBtn: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
  },
  dbInfoBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  infoSectionCard: {
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 12,
  },
  infoSectionHeader: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 6,
  },
  infoSectionText: {
    fontSize: 13,
    lineHeight: 18,
  },
  infoSectionBullet: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
});
