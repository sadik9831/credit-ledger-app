import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  Alert,
  Modal,
} from 'react-native';
import { useState, useEffect, useContext } from 'react';
import { router } from 'expo-router';
import { db } from '../../firebaseConfig';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  updateDoc,
  Timestamp,
  type QueryConstraint,
} from '../../firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { exportReportsPDF, exportCSV, exportExcel } from '../../utils/pdfExport';
import { GstBillsCard } from '../../components/GstBillsCard';
import { CUSTOMER_LEDGER } from '../../utils/ledgerSync';
import { attachmentsLabel, attachmentsSummary, transactionAttachments } from '../../utils/attachments';
import { saveInBackground, previewPartyBalance } from '../../utils/offlineWrites';
import { BIN_DAYS, moveQuickPaymentToBin } from '../../utils/recycleBin';
import {
  DATE_FILTER_OPTIONS,
  DateRange,
  isDateInRange,
  formatDate,
  formatDateToDMY,
  formatDateInputAsTyping,
  formatDateForFileName,
  parseDateString,
  getTransactionTimestamp,
} from '../../utils/dateFilters';

interface TransactionReport {
  id: string;
  transactionId?: string;
  /** Customer a quick payment belongs to */
  customerId?: string;
  source: 'customer' | 'vendor' | 'quick_payment';
  name: string;
  type: string;
  amount: number;
  description: string;
  date: any;
  invoiceNo?: string;
  /** Ledger transaction number: CTN-0001 (customers) / VTN-0001 (vendors) */
  txnNo?: string;
  billAttachment?: any;
  moreAttachments?: any[];
  invoicePhoto?: string;
}

function generateReportFilename(prefix = 'Credit_Ledger_Report') {
  return `${prefix}_${formatDateForFileName()}`;
}

/**
 * Start of the selected report period in ms (0 = all time / no lower bound).
 * Used to download only that period instead of the whole history.
 */
function getRangeStartMs(range: DateRange, customStart: string): number {
  const now = new Date();
  switch (range) {
    case 'today':
      return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    case 'week': {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      start.setDate(start.getDate() - start.getDay()); // Sunday, same as isDateInRange
      return start.getTime();
    }
    case 'month':
      return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    case 'last30':
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30).getTime();
    case 'custom': {
      const ms = customStart.length === 10 ? parseDateString(customStart) : 0;
      return ms ? new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime() : 0;
    }
    default:
      return 0;
  }
}

/**
 * Live-subscribes to one of the user's transaction collections, limited to records dated on or
 * after `startMs` (0 = everything).
 *
 * The date-limited query needs a composite index (userId ↑, date ↑) per collection. Until that
 * index exists Firestore rejects the query, and we fall back to loading the full history
 * (the old behaviour) — the screen filters by date either way.
 */
function subscribeInRange(
  collectionName: string,
  userId: string,
  startMs: number,
  onData: (rows: any[]) => void
): () => void {
  const toRows = (snap: any) => {
    const list: any[] = [];
    snap.forEach((d: any) => list.push({ id: d.id, ...d.data() }));
    return list;
  };

  const base: QueryConstraint[] = [where('userId', '==', userId)];
  let unsubscribe = () => {};
  let stopped = false;

  const subscribeAll = () => {
    unsubscribe = onSnapshot(query(collection(db, collectionName), ...base), (snap) => onData(toRows(snap)));
  };

  if (!startMs) {
    subscribeAll();
  } else {
    unsubscribe = onSnapshot(
      query(collection(db, collectionName), ...base, where('date', '>=', Timestamp.fromMillis(startMs))),
      (snap) => onData(toRows(snap)),
      (error) => {
        if (stopped) return;
        console.warn(
          `[reports] date-limited query on ${collectionName} unavailable (${(error as { code?: string }).code ?? 'error'}); loading full history.`,
          error.message
        );
        subscribeAll();
      }
    );
  }

  return () => {
    stopped = true;
    unsubscribe();
  };
}

export default function ReportsScreen() {
  const { user } = useContext(AuthContext);
  const { colors, isDark } = useTheme();
  const { profile } = useBusiness();

  const [rawCustomerTrans, setRawCustomerTrans] = useState<any[]>([]);
  const [rawVendorTrans, setRawVendorTrans] = useState<any[]>([]);
  const [rawQuickPayments, setRawQuickPayments] = useState<any[]>([]);
  const [customerMap, setCustomerMap] = useState<Record<string, string>>({});
  const [vendorMap, setVendorMap] = useState<Record<string, string>>({});

  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'customer' | 'vendor' | 'payment'>('all');
  const [dateFilter, setDateFilter] = useState<DateRange>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  // Export action modal
  const [showExportModal, setShowExportModal] = useState(false);

  // Quick Payment Edit/Delete Modal
  const [selectedQuickPayment, setSelectedQuickPayment] = useState<any | null>(null);
  const [editPaymentName, setEditPaymentName] = useState('');
  const [editPaymentAmount, setEditPaymentAmount] = useState('');
  const [editPaymentDesc, setEditPaymentDesc] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Load customer and vendor name lookup maps
  useEffect(() => {
    if (!user) return;

    const custQuery = query(collection(db, 'customers'), where('userId', '==', user.uid));
    const unsubscribeCust = onSnapshot(custQuery, (snap) => {
      const map: Record<string, string> = {};
      snap.forEach((d) => {
        map[d.id] = d.data().name || 'Customer';
      });
      setCustomerMap(map);
    });

    const vendQuery = query(collection(db, 'vendors'), where('userId', '==', user.uid));
    const unsubscribeVend = onSnapshot(vendQuery, (snap) => {
      const map: Record<string, string> = {};
      snap.forEach((d) => {
        map[d.id] = d.data().name || 'Vendor';
      });
      setVendorMap(map);
    });

    return () => {
      unsubscribeCust();
      unsubscribeVend();
    };
  }, [user]);

  // Earliest date the selected period needs (0 = all time). Only that period is downloaded.
  const rangeStartMs = getRangeStartMs(dateFilter, customStart);

  // Load all 3 transaction streams for the selected period
  useEffect(() => {
    if (!user) return;

    const unsubCustTrans = subscribeInRange('transactions', user.uid, rangeStartMs, setRawCustomerTrans);
    const unsubVendTrans = subscribeInRange('vendor_transactions', user.uid, rangeStartMs, setRawVendorTrans);
    const unsubQuick = subscribeInRange('quick_payments', user.uid, rangeStartMs, setRawQuickPayments);

    return () => {
      unsubCustTrans();
      unsubVendTrans();
      unsubQuick();
    };
  }, [user, rangeStartMs]);

  // Transaction numbers of customer transactions, used to label linked quick payments
  const customerTxnNoById: Record<string, string | undefined> = {};
  rawCustomerTrans.forEach((t: any) => {
    customerTxnNoById[t.id] = t.txnNo;
  });

  // Combine and format transactions with resolved entity names
  const allTransactions: TransactionReport[] = [
    ...rawCustomerTrans.map((t) => ({
      id: t.id,
      source: 'customer' as const,
      name: (t.customerId && customerMap[t.customerId]) || t.customerName || 'Customer',
      type: t.type,
      amount: t.amount || 0,
      description: t.description || 'Customer Transaction',
      invoiceNo: t.invoiceNo,
      txnNo: t.txnNo,
      date: t.date,
      billAttachment: t.billAttachment,
      moreAttachments: t.moreAttachments,
      invoicePhoto: t.invoicePhoto,
    })),
    ...rawVendorTrans.map((t) => ({
      id: t.id,
      source: 'vendor' as const,
      name: (t.vendorId && vendorMap[t.vendorId]) || t.vendorName || 'Vendor',
      type: t.type,
      amount: t.amount || 0,
      description: t.description || 'Vendor Transaction',
      invoiceNo: t.invoiceNo,
      txnNo: t.txnNo,
      date: t.date,
      billAttachment: t.billAttachment,
      moreAttachments: t.moreAttachments,
      invoicePhoto: t.invoicePhoto,
    })),
    ...rawQuickPayments.map((t) => ({
      id: t.id,
      transactionId: t.transactionId,
      customerId: t.customerId ?? undefined,
      source: 'quick_payment' as const,
      name: t.customerName || 'Quick Payment',
      type: 'payment',
      amount: t.amount || 0,
      description: t.description || 'Quick Dashboard Payment',
      // Quick payments share the number of the customer transaction they created
      txnNo: t.transactionId ? customerTxnNoById[t.transactionId] : undefined,
      date: t.date,
    })),
  ].sort((a, b) => {
    const aTime = getTransactionTimestamp(a);
    const bTime = getTransactionTimestamp(b);
    if (bTime !== aTime) {
      return bTime - aTime;
    }
    return (b.id || '').localeCompare(a.id || '');
  });

  // Apply filters (search, source, date range with optional custom bounds)
  const filteredTransactions = allTransactions.filter((t) => {
    // Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim().replace(/^#/, '');
      const match =
        (t.txnNo && t.txnNo.toLowerCase().includes(q)) ||
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        (t.invoiceNo && t.invoiceNo.toLowerCase().includes(q)) ||
        t.amount.toString().includes(q);
      if (!match) return false;
    }

    // Source filter
    if (sourceFilter === 'customer' && t.source !== 'customer') return false;
    if (sourceFilter === 'vendor' && t.source !== 'vendor') return false;
    if (sourceFilter === 'payment' && t.type !== 'payment') return false;

    // Date range filter
    if (!isDateInRange(t.date, dateFilter, customStart, customEnd)) return false;

    return true;
  });

  // Calculate totals for filtered items
  const calculateTotals = () => {
    let totalCredit = 0;
    let totalDebit = 0;
    let totalPayment = 0;

    filteredTransactions.forEach((t) => {
      if (t.type === 'credit') totalCredit += t.amount;
      else if (t.type === 'debit') totalDebit += t.amount;
      else if (t.type === 'payment') totalPayment += t.amount;
    });

    return { totalCredit, totalDebit, totalPayment };
  };

  const totals = calculateTotals();

  // Export handlers
  const handleExportPDF = async () => {
    setShowExportModal(false);
    if (filteredTransactions.length === 0) {
      Alert.alert('Notice', 'No transactions to export for the selected filter.');
      return;
    }
    await exportReportsPDF(
      filteredTransactions,
      totals,
      { type: sourceFilter, dateRange: dateFilter },
      profile
    );
  };

  const handleExportExcel = async () => {
    setShowExportModal(false);
    if (filteredTransactions.length === 0) {
      Alert.alert('Notice', 'No transactions to export for the selected filter.');
      return;
    }
    const headers = [
      '#',
      'Date',
      'Entity / Party Name',
      'Invoice / Bill No',
      'Ledger Source',
      'Type',
      'Amount (INR)',
      'CTN / VTN No',
      'Description / Memo',
      'Has Bill Attachment',
    ];
    const rows = filteredTransactions.map((t, idx) => [
      idx + 1,
      formatDate(t.date),
      t.name,
      t.invoiceNo || '-',
      t.source === 'quick_payment' ? 'Quick Payment' : t.source === 'customer' ? 'Customer' : 'Vendor',
      t.type.toUpperCase(),
      t.amount,
      t.txnNo || '-',
      t.description || '',
      attachmentsSummary(t),
    ]);

    await exportExcel(
      generateReportFilename('Credit_Ledger_Report'),
      headers,
      rows,
      'Audit_Report'
    );
  };

  const handleExportCSV = async () => {
    setShowExportModal(false);
    if (filteredTransactions.length === 0) {
      Alert.alert('Notice', 'No transactions to export for the selected filter.');
      return;
    }
    const headers = ['#', 'Date', 'Entity Name', 'Invoice / Bill No', 'Source', 'Type', 'Amount (INR)', 'CTN / VTN No', 'Description'];
    const rows = filteredTransactions.map((t, idx) => [
      idx + 1,
      formatDate(t.date),
      t.name,
      t.invoiceNo || '-',
      t.source === 'quick_payment' ? 'Quick Payment' : t.source === 'customer' ? 'Customer' : 'Vendor',
      t.type,
      t.amount,
      t.txnNo || '-',
      t.description,
    ]);

    await exportCSV(generateReportFilename('Credit_Ledger_Report'), headers, rows);
  };

  // Quick Payment Edit / Delete actions
  const openEditQuickPayment = (item: TransactionReport) => {
    setSelectedQuickPayment(item);
    setEditPaymentName(item.name);
    setEditPaymentAmount(item.amount.toString());
    setEditPaymentDesc(item.description);
  };

  const handleSaveQuickPayment = async () => {
    if (!selectedQuickPayment) return;
    if (!editPaymentName.trim() || !editPaymentAmount.trim()) {
      Alert.alert('Required', 'Please enter customer name and amount');
      return;
    }
    const parsed = parseFloat(editPaymentAmount);
    if (isNaN(parsed) || parsed <= 0) {
      Alert.alert('Invalid', 'Please enter a valid amount');
      return;
    }

    setSavingEdit(true);
    try {
      // Not awaited: offline the change is stored on the phone at once and uploaded later
      saveInBackground(
        updateDoc(doc(db, 'quick_payments', selectedQuickPayment.id), {
          customerName: editPaymentName.trim(),
          amount: parsed,
          description: editPaymentDesc.trim() || 'Quick payment from dashboard',
        }),
        'payment'
      );
      if (selectedQuickPayment.transactionId) {
        updateDoc(doc(db, 'transactions', selectedQuickPayment.transactionId), {
          customerName: editPaymentName.trim(),
          amount: parsed,
          description: editPaymentDesc.trim() || 'Payment received (Quick Record)',
          // Typed text is kept; blank lets the ledger sync write the payment split description
          autoDescription: !editPaymentDesc.trim(),
        }).catch(() => {
          // Ignore if linked transaction was not found
        });
        previewPartyBalance(CUSTOMER_LEDGER, { id: selectedQuickPayment.customerId }, {
          balance: -(parsed - (Number(selectedQuickPayment.amount) || 0)),
        });
      }
      setSelectedQuickPayment(null);
      Alert.alert('Success', 'Quick payment updated successfully');
    } catch (e: any) {
      Alert.alert('Error', e.message || 'Failed to update payment');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteQuickPayment = () => {
    if (!selectedQuickPayment) return;
    Alert.alert(
      'Delete Quick Payment',
      `Are you sure you want to delete the payment of ₹ ${selectedQuickPayment.amount} for "${selectedQuickPayment.name}"? It stays in the Recycle Bin for ${BIN_DAYS} days.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!user) return;
            try {
              await moveQuickPaymentToBin(user.uid, {
                id: selectedQuickPayment.id,
                transactionId: selectedQuickPayment.transactionId,
                customerId: selectedQuickPayment.customerId,
                customerName: selectedQuickPayment.name,
                amount: selectedQuickPayment.amount,
                date: selectedQuickPayment.date,
              });
              if (selectedQuickPayment.transactionId) {
                previewPartyBalance(CUSTOMER_LEDGER, { id: selectedQuickPayment.customerId }, {
                  balance: Number(selectedQuickPayment.amount) || 0,
                  count: -1,
                });
              }
              setSelectedQuickPayment(null);
              Alert.alert('Deleted', 'Payment record has been removed.');
            } catch (e: any) {
              Alert.alert('Error', e.message || 'Failed to delete payment');
            }
          },
        },
      ]
    );
  };

  // Indian Financial Year calculation helper
  const setIndianFinancialYear = () => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const startYear = now.getMonth() >= 3 ? currentYear : currentYear - 1;
    const endYear = startYear + 1;
    setCustomStart(`01/04/${startYear}`);
    setCustomEnd(`31/03/${endYear}`);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        {/* GST bills of a month in one PDF (GST audit / return) */}
        {user ? <GstBillsCard userId={user.uid} /> : null}

        {/* Stock reports (order list, profit, dead stock, value, counter sales) live on the Stock screen */}
        <TouchableOpacity
          style={[styles.stockReportsLink, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => router.push({ pathname: '/(app)/stock', params: { list: String(Date.now()), filter: '', view: 'reports' } })}
          accessibilityRole="button"
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.stockReportsTitle, { color: colors.text }]}>📦 Stock reports</Text>
            <Text style={[styles.stockReportsSub, { color: colors.textSecondary }]}>Order list · profit · dead stock · stock value · counter sales</Text>
          </View>
          <Text style={{ fontSize: 20, color: colors.textSecondary }}>›</Text>
        </TouchableOpacity>

        {/* Top Control Bar: Search & Single Unified Export Button */}
        <View style={styles.topControlSection}>
          <TextInput
            style={[
              styles.searchInput,
              { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
            ]}
            placeholder="🔍 Search by CTN/VTN no, name, memo, or amount..."
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholderTextColor="#999"
          />

          {/* Unified Export Button */}
          <TouchableOpacity
            style={[styles.exportUnifiedBtn, { backgroundColor: colors.primary }]}
            onPress={() => setShowExportModal(true)}
            activeOpacity={0.8}
          >
            <Text style={styles.exportUnifiedBtnText}>📤 Export Report (Excel / PDF / CSV)</Text>
          </TouchableOpacity>
        </View>

        {/* Source Filter Tabs */}
        <View style={styles.filterSection}>
          <TouchableOpacity
            style={[
              styles.filterButton,
              { backgroundColor: colors.card, borderColor: colors.border },
              sourceFilter === 'all' && { backgroundColor: colors.primary, borderColor: colors.primary },
            ]}
            onPress={() => setSourceFilter('all')}
          >
            <Text
              style={[
                styles.filterButtonText,
                { color: colors.text },
                sourceFilter === 'all' && { color: '#fff', fontWeight: 'bold' },
              ]}
            >
              All ({allTransactions.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterButton,
              { backgroundColor: colors.card, borderColor: colors.border },
              sourceFilter === 'customer' && { backgroundColor: colors.primary, borderColor: colors.primary },
            ]}
            onPress={() => setSourceFilter('customer')}
          >
            <Text
              style={[
                styles.filterButtonText,
                { color: colors.text },
                sourceFilter === 'customer' && { color: '#fff', fontWeight: 'bold' },
              ]}
            >
              Customers
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterButton,
              { backgroundColor: colors.card, borderColor: colors.border },
              sourceFilter === 'vendor' && { backgroundColor: colors.primary, borderColor: colors.primary },
            ]}
            onPress={() => setSourceFilter('vendor')}
          >
            <Text
              style={[
                styles.filterButtonText,
                { color: colors.text },
                sourceFilter === 'vendor' && { color: '#fff', fontWeight: 'bold' },
              ]}
            >
              Vendors
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterButton,
              { backgroundColor: colors.card, borderColor: colors.border },
              sourceFilter === 'payment' && { backgroundColor: colors.primary, borderColor: colors.primary },
            ]}
            onPress={() => setSourceFilter('payment')}
          >
            <Text
              style={[
                styles.filterButtonText,
                { color: colors.text },
                sourceFilter === 'payment' && { color: '#fff', fontWeight: 'bold' },
              ]}
            >
              Payments
            </Text>
          </TouchableOpacity>
        </View>

        {/* Date Range Filter Pills */}
        <View style={styles.dateFilterContainer}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dateFilterScroll}>
            {DATE_FILTER_OPTIONS.map((opt) => {
              const isActive = dateFilter === opt.id;
              return (
                <TouchableOpacity
                  key={opt.id}
                  style={[
                    styles.datePill,
                    {
                      backgroundColor: isActive ? colors.primary : colors.card,
                      borderColor: isActive ? colors.primary : colors.border,
                    },
                  ]}
                  onPress={() => setDateFilter(opt.id)}
                >
                  <Text
                    style={[
                      styles.datePillText,
                      { color: isActive ? '#fff' : colors.text },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        {/* Custom Period Picker Section (Visible when 'custom' is selected) */}
        {dateFilter === 'custom' && (
          <View style={[styles.customPeriodCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.customPeriodHeader}>
              <Text style={[styles.customPeriodTitle, { color: colors.text }]}>
                📅 Custom Audit Period
              </Text>
              <TouchableOpacity onPress={setIndianFinancialYear}>
                <Text style={[styles.customPeriodPreset, { color: colors.primary }]}>
                  ⚡ Current FY (Apr-Mar)
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.customDateInputsRow}>
              <View style={styles.dateInputCol}>
                <Text style={[styles.dateInputLabel, { color: colors.textSecondary }]}>From Date</Text>
                <TextInput
                  style={[
                    styles.dateInput,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="DD/MM/YYYY"
                  value={customStart}
                  onChangeText={(text) => setCustomStart(formatDateInputAsTyping(text))}
                  keyboardType="number-pad"
                  maxLength={10}
                  placeholderTextColor="#999"
                />
              </View>

              <View style={styles.dateInputCol}>
                <Text style={[styles.dateInputLabel, { color: colors.textSecondary }]}>To Date</Text>
                <TextInput
                  style={[
                    styles.dateInput,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="DD/MM/YYYY"
                  value={customEnd}
                  onChangeText={(text) => setCustomEnd(formatDateInputAsTyping(text))}
                  keyboardType="number-pad"
                  maxLength={10}
                  placeholderTextColor="#999"
                />
              </View>
            </View>

            {/* Quick shortcuts */}
            <View style={styles.quickShortcutsRow}>
              <TouchableOpacity
                style={[styles.shortcutBtn, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => {
                  const now = new Date();
                  const start = new Date(now.getFullYear(), now.getMonth(), 1);
                  setCustomStart(formatDateToDMY(start));
                  setCustomEnd(formatDateToDMY(now));
                }}
              >
                <Text style={[styles.shortcutText, { color: colors.text }]}>Month to Date</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.shortcutBtn, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => {
                  const now = new Date();
                  const start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
                  setCustomStart(formatDateToDMY(start));
                  setCustomEnd(formatDateToDMY(now));
                }}
              >
                <Text style={[styles.shortcutText, { color: colors.text }]}>Last 90 Days</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.shortcutBtn, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => {
                  setCustomStart('');
                  setCustomEnd('');
                }}
              >
                <Text style={[styles.shortcutText, { color: colors.textSecondary }]}>Clear</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Summary Metric Cards */}
        <View style={styles.summarySection}>
          <View
            style={[
              styles.summaryCard,
              { backgroundColor: colors.card, borderColor: '#F59E0B' },
            ]}
          >
            <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
              Customer Credits
            </Text>
            <Text style={[styles.summaryAmount, { color: '#B45309' }]}>
              ₹ {totals.totalCredit.toLocaleString('en-IN')}
            </Text>
          </View>

          <View
            style={[
              styles.summaryCard,
              { backgroundColor: colors.card, borderColor: colors.accent },
            ]}
          >
            <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
              Vendor Debits
            </Text>
            <Text style={[styles.summaryAmount, { color: colors.accent }]}>
              ₹ {totals.totalDebit.toLocaleString('en-IN')}
            </Text>
          </View>

          <View
            style={[
              styles.summaryCard,
              { backgroundColor: colors.card, borderColor: '#10B981' },
            ]}
          >
            <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
              Payments Received
            </Text>
            <Text style={[styles.summaryAmount, { color: '#15803D' }]}>
              ₹ {totals.totalPayment.toLocaleString('en-IN')}
            </Text>
          </View>
        </View>

        {/* Transactions Audit List */}
        <View style={styles.section}>
          <View style={styles.listHeaderRow}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Audit Trail ({filteredTransactions.length})
            </Text>
            <Text style={{ fontSize: 12, color: colors.textSecondary }}>
              Sorted newest first
            </Text>
          </View>

          {filteredTransactions.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                No transactions match your current filters.
              </Text>
            </View>
          ) : (
            filteredTransactions.map((item) => {
              // Color coding based on user request:
              // Payment Received = Green (#10B981)
              // Customer Credit = Yellow/Amber (#EAB308)
              const isPayment = item.type === 'payment';
              const isCustomerCredit = item.source === 'customer' && item.type === 'credit';
              const isVendorDebit = item.source === 'vendor' && item.type === 'debit';

              let borderColor = colors.border;
              let amountColor = colors.text;
              let typeBadgeBg = colors.surfaceSecondary;
              let typeBadgeText = colors.text;
              let typeLabel = item.type.toUpperCase();

              if (isPayment) {
                borderColor = '#10B981';
                amountColor = '#15803D';
                typeBadgeBg = isDark ? '#064E3B' : '#DCFCE7';
                typeBadgeText = '#15803D';
                typeLabel = '✔ Payment Received';
              } else if (isCustomerCredit) {
                borderColor = '#EAB308';
                amountColor = '#B45309';
                typeBadgeBg = isDark ? '#451A03' : '#FEF9C3';
                typeBadgeText = '#B45309';
                typeLabel = '⏳ Credit (Udhar)';
              } else if (isVendorDebit) {
                borderColor = colors.accent;
                amountColor = colors.accent;
                typeBadgeBg = isDark ? '#3D2010' : '#FFEDD5';
                typeBadgeText = colors.accent;
                typeLabel = '📦 Vendor Purchase';
              }

              return (
                <TouchableOpacity
                  key={item.id}
                  style={[
                    styles.transactionCard,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                      borderLeftColor: borderColor,
                      borderLeftWidth: 5,
                    },
                  ]}
                  activeOpacity={item.source === 'quick_payment' ? 0.7 : 1}
                  onPress={() => {
                    if (item.source === 'quick_payment') {
                      openEditQuickPayment(item);
                    }
                  }}
                >
                  <View style={styles.transactionHeader}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      {item.txnNo ? (
                        <Text style={[styles.txnNoText, { color: colors.primary }]}>#{item.txnNo}</Text>
                      ) : null}
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 2 }}>
                        <Text style={[styles.transactionName, { color: colors.text }]}>
                          {item.name}
                        </Text>
                        {item.invoiceNo ? (
                          <View style={[styles.invoicePill, { backgroundColor: colors.primaryTint }]}>
                            <Text style={[styles.invoicePillText, { color: colors.primary }]}>🧾 {item.invoiceNo}</Text>
                          </View>
                        ) : null}
                        {transactionAttachments(item).length ? (
                          <View style={[styles.invoicePill, { backgroundColor: isDark ? '#064E3B' : '#DCFCE7' }]}>
                            <Text style={[styles.invoicePillText, { color: '#15803D' }]}>
                              {attachmentsLabel(transactionAttachments(item))}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={[styles.transactionDesc, { color: colors.textSecondary }]}>
                        {item.description}
                      </Text>
                    </View>

                    <View style={{ alignItems: 'flex-end', gap: 4 }}>
                      <View
                        style={[
                          styles.sourceTag,
                          {
                            backgroundColor:
                              item.source === 'quick_payment'
                                ? isDark ? '#3B2E0A' : '#FEF3C7'
                                : item.source === 'customer'
                                ? colors.primaryTint
                                : isDark ? '#3D2010' : '#FFEDD5',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.sourceTagText,
                            {
                              color:
                                item.source === 'quick_payment'
                                  ? '#D97706'
                                  : item.source === 'customer'
                                  ? colors.primary
                                  : colors.accent,
                            },
                          ]}
                        >
                          {item.source === 'quick_payment'
                            ? '⚡ Quick Pay (Tap to Edit)'
                            : item.source === 'customer'
                            ? '👥 Customer'
                            : '🏢 Vendor'}
                        </Text>
                      </View>

                      {/* Type Badge */}
                      <View style={[styles.typeBadge, { backgroundColor: typeBadgeBg }]}>
                        <Text style={[styles.typeBadgeText, { color: typeBadgeText }]}>
                          {typeLabel}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View style={styles.transactionFooter}>
                    <Text style={[styles.transactionDate, { color: colors.textSecondary }]}>
                      {formatDate(item.date)}
                    </Text>
                    <Text style={[styles.transactionAmount, { color: amountColor }]}>
                      {isPayment ? '- ' : '+ '}₹ {item.amount.toLocaleString('en-IN')}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })
          )}
        </View>

        <View style={styles.spacing} />
      </ScrollView>

      {/* Unified Export Format Selection Modal */}
      <Modal visible={showExportModal} transparent animationType="fade" onRequestClose={() => setShowExportModal(false)}>
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.exportModalContent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              📤 Export Audit Report
            </Text>
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              Export {filteredTransactions.length} transaction records in your preferred format:
            </Text>

            <TouchableOpacity
              style={[styles.exportOptionCard, { borderColor: '#107C41', backgroundColor: isDark ? '#064E3B20' : '#F0FDF4' }]}
              onPress={handleExportExcel}
              activeOpacity={0.8}
            >
              <Text style={styles.exportOptionIcon}>📊</Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.exportOptionTitle, { color: '#107C41' }]}>
                  Excel Spreadsheet (.xlsx)
                </Text>
                <Text style={[styles.exportOptionDesc, { color: colors.textSecondary }]}>
                  Detailed spreadsheet with columns, formula-ready values & party names.
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.exportOptionCard, { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}
              onPress={handleExportPDF}
              activeOpacity={0.8}
            >
              <Text style={styles.exportOptionIcon}>📄</Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.exportOptionTitle, { color: colors.primary }]}>
                  PDF Statement Document (.pdf)
                </Text>
                <Text style={[styles.exportOptionDesc, { color: colors.textSecondary }]}>
                  Print-ready statement with your business header, totals & signature area.
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.exportOptionCard, { borderColor: colors.secondary, backgroundColor: isDark ? '#3D201020' : '#FFFBEB' }]}
              onPress={handleExportCSV}
              activeOpacity={0.8}
            >
              <Text style={styles.exportOptionIcon}>📑</Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.exportOptionTitle, { color: colors.secondary }]}>
                  CSV Spreadsheet File (.csv)
                </Text>
                <Text style={[styles.exportOptionDesc, { color: colors.textSecondary }]}>
                  Standard comma-separated format compatible with all accounting tools.
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.cancelModalBtn, { backgroundColor: colors.surfaceSecondary }]}
              onPress={() => setShowExportModal(false)}
            >
              <Text style={[styles.cancelModalBtnText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Edit Quick Payment Modal */}
      <Modal visible={!!selectedQuickPayment} transparent animationType="slide" onRequestClose={() => setSelectedQuickPayment(null)}>
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              ✏️ Edit Quick Payment
            </Text>
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              Update or delete this payment transaction.
            </Text>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Customer / Party Name *</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              value={editPaymentName}
              onChangeText={setEditPaymentName}
              placeholderTextColor="#999"
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Payment Amount (₹) *</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              value={editPaymentAmount}
              onChangeText={setEditPaymentAmount}
              keyboardType="decimal-pad"
              placeholderTextColor="#999"
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Description / Remarks</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              value={editPaymentDesc}
              onChangeText={setEditPaymentDesc}
              placeholderTextColor="#999"
            />

            <View style={styles.buttonGroup}>
              <TouchableOpacity
                style={[styles.deleteBtn, { backgroundColor: '#FEE2E2', borderColor: '#EF4444' }]}
                onPress={handleDeleteQuickPayment}
                disabled={savingEdit}
              >
                <Text style={{ color: '#DC2626', fontWeight: 'bold' }}>🗑️ Delete</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => setSelectedQuickPayment(null)}
                disabled={savingEdit}
              >
                <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.submitButton, { backgroundColor: colors.primary }, savingEdit && { opacity: 0.6 }]}
                onPress={handleSaveQuickPayment}
                disabled={savingEdit}
              >
                <Text style={styles.submitButtonText}>
                  {savingEdit ? 'Saving...' : 'Save'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  stockReportsLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
  },
  stockReportsTitle: { fontSize: 15, fontWeight: '700' },
  stockReportsSub: { fontSize: 12, marginTop: 2 },
  container: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  topControlSection: {
    paddingHorizontal: 16,
    paddingTop: 16,
    marginBottom: 12,
  },
  searchInput: {
    borderWidth: 1,
    padding: 12,
    borderRadius: 8,
    fontSize: 14,
    marginBottom: 10,
  },
  exportUnifiedBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  exportUnifiedBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  filterSection: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginBottom: 10,
    gap: 6,
  },
  filterButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
  },
  filterButtonText: {
    fontSize: 12,
    fontWeight: '500',
  },
  dateFilterContainer: {
    marginBottom: 12,
  },
  dateFilterScroll: {
    paddingHorizontal: 16,
    gap: 8,
  },
  datePill: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  datePillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  customPeriodCard: {
    marginHorizontal: 16,
    marginBottom: 14,
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  customPeriodHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  customPeriodTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  customPeriodPreset: {
    fontSize: 12,
    fontWeight: '700',
  },
  customDateInputsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  dateInputCol: {
    flex: 1,
  },
  dateInputLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 4,
  },
  dateInput: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    fontSize: 13,
  },
  quickShortcutsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  shortcutBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  shortcutText: {
    fontSize: 11,
    fontWeight: '600',
  },
  summarySection: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginBottom: 16,
    gap: 8,
  },
  summaryCard: {
    flex: 1,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 10,
    marginBottom: 4,
    textAlign: 'center',
    fontWeight: '600',
  },
  summaryAmount: {
    fontSize: 14,
    fontWeight: 'bold',
  },
  section: {
    paddingHorizontal: 16,
  },
  listHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  transactionCard: {
    padding: 14,
    marginBottom: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  transactionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  txnNoText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.3,
    marginBottom: 2,
  },
  transactionName: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  transactionDesc: {
    fontSize: 12,
  },
  sourceTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  sourceTagText: {
    fontSize: 10,
    fontWeight: '700',
  },
  typeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  typeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  transactionFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  transactionDate: {
    fontSize: 11,
  },
  transactionAmount: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
  },
  emptyText: {
    fontSize: 14,
  },
  spacing: {
    height: 40,
  },
  invoicePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  invoicePillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  exportModalContent: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    padding: 22,
    elevation: 5,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 6,
  },
  modalSubtitle: {
    fontSize: 13,
    marginBottom: 18,
  },
  exportOptionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    borderRadius: 10,
    borderWidth: 1.5,
    marginBottom: 12,
    gap: 12,
  },
  exportOptionIcon: {
    fontSize: 26,
  },
  exportOptionTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 2,
  },
  exportOptionDesc: {
    fontSize: 11,
    lineHeight: 15,
  },
  cancelModalBtn: {
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 4,
  },
  cancelModalBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalContent: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    padding: 22,
    elevation: 5,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
    marginTop: 10,
  },
  input: {
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    fontSize: 14,
  },
  buttonGroup: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 20,
  },
  cancelButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    justifyContent: 'center',
  },
  cancelButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  deleteBtn: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    marginRight: 'auto',
  },
  submitButton: {
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 8,
    justifyContent: 'center',
  },
  submitButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
});
