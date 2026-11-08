import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { useState, useEffect, useContext } from 'react';
import { db } from '../../firebaseConfig';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { exportReportsPDF, exportCSV, exportExcel } from '../../utils/pdfExport';
import {
  DATE_FILTER_OPTIONS,
  DateRange,
  isDateInRange,
  formatDate,
} from '../../utils/dateFilters';

interface TransactionReport {
  id: string;
  source: 'customer' | 'vendor' | 'quick_payment';
  name: string;
  type: string;
  amount: number;
  description: string;
  date: any;
  invoiceNo?: string;
  billAttachment?: any;
  invoicePhoto?: string;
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
  const [dateFilter, setDateFilter] = useState<DateRange>('all');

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

  // Load all 3 transaction streams
  useEffect(() => {
    if (!user) return;

    const custTransQuery = query(collection(db, 'transactions'), where('userId', '==', user.uid));
    const unsubCustTrans = onSnapshot(custTransQuery, (snap) => {
      const list: any[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      setRawCustomerTrans(list);
    });

    const vendTransQuery = query(collection(db, 'vendor_transactions'), where('userId', '==', user.uid));
    const unsubVendTrans = onSnapshot(vendTransQuery, (snap) => {
      const list: any[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      setRawVendorTrans(list);
    });

    const quickQuery = query(collection(db, 'quick_payments'), where('userId', '==', user.uid));
    const unsubQuick = onSnapshot(quickQuery, (snap) => {
      const list: any[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      setRawQuickPayments(list);
    });

    return () => {
      unsubCustTrans();
      unsubVendTrans();
      unsubQuick();
    };
  }, [user]);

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
      date: t.date,
      billAttachment: t.billAttachment,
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
      date: t.date,
      billAttachment: t.billAttachment,
      invoicePhoto: t.invoicePhoto,
    })),
    ...rawQuickPayments.map((t) => ({
      id: t.id,
      source: 'quick_payment' as const,
      name: t.customerName || 'Quick Payment',
      type: 'payment',
      amount: t.amount || 0,
      description: t.description || 'Quick Dashboard Payment',
      date: t.date,
    })),
  ].sort((a, b) => {
    const aTime = a.date?.seconds || (a.date instanceof Date ? a.date.getTime() / 1000 : 0);
    const bTime = b.date?.seconds || (b.date instanceof Date ? b.date.getTime() / 1000 : 0);
    return bTime - aTime;
  });

  // Apply filters (search, source, date range)
  const filteredTransactions = allTransactions.filter((t) => {
    // Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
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
    if (!isDateInRange(t.date, dateFilter)) return false;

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
      t.description || '',
      t.billAttachment || t.invoicePhoto ? 'Yes' : 'No',
    ]);

    await exportExcel(
      `credit_ledger_report_${Date.now()}`,
      headers,
      rows,
      'Audit_Report'
    );
  };

  const handleExportCSV = async () => {
    if (filteredTransactions.length === 0) {
      Alert.alert('Notice', 'No transactions to export for the selected filter.');
      return;
    }
    const headers = ['#', 'Date', 'Entity Name', 'Invoice / Bill No', 'Source', 'Type', 'Amount (INR)', 'Description'];
    const rows = filteredTransactions.map((t, idx) => [
      idx + 1,
      formatDate(t.date),
      t.name,
      t.invoiceNo || '-',
      t.source === 'quick_payment' ? 'Quick Payment' : t.source === 'customer' ? 'Customer' : 'Vendor',
      t.type,
      t.amount,
      t.description,
    ]);

    await exportCSV(`credit_ledger_report_${Date.now()}`, headers, rows);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        {/* Top Control Bar: Search & Export Buttons */}
        <View style={styles.topControlSection}>
          <TextInput
            style={[
              styles.searchInput,
              { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
            ]}
            placeholder="🔍 Search transactions by name, memo, or amount..."
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholderTextColor="#999"
          />

          <View style={styles.exportButtonGroup}>
            <TouchableOpacity
              style={[styles.exportBtn, { backgroundColor: '#107C41' }]}
              onPress={handleExportExcel}
            >
              <Text style={styles.exportBtnText}>📊 Export Excel (.xlsx)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.exportBtn, { backgroundColor: colors.primary }]}
              onPress={handleExportPDF}
            >
              <Text style={styles.exportBtnText}>📄 PDF</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.exportBtn, { backgroundColor: colors.secondary }]}
              onPress={handleExportCSV}
            >
              <Text style={styles.exportBtnText}>📑 CSV</Text>
            </TouchableOpacity>
          </View>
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

        {/* Summary Metric Cards */}
        <View style={styles.summarySection}>
          <View
            style={[
              styles.summaryCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
              Customer Credits
            </Text>
            <Text style={[styles.summaryAmount, { color: colors.secondary }]}>
              ₹ {totals.totalCredit.toLocaleString('en-IN')}
            </Text>
          </View>

          <View
            style={[
              styles.summaryCard,
              { backgroundColor: colors.card, borderColor: colors.border },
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
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
              Total Payments
            </Text>
            <Text style={[styles.summaryAmount, { color: colors.purple }]}>
              ₹ {totals.totalPayment.toLocaleString('en-IN')}
            </Text>
          </View>
        </View>

        {/* Transactions List */}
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
              return (
                <View
                  key={item.id}
                  style={[
                    styles.transactionCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                  ]}
                >
                  <View style={styles.transactionHeader}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 2 }}>
                        <Text style={[styles.transactionName, { color: colors.text }]}>
                          {item.name}
                        </Text>
                        {item.invoiceNo ? (
                          <View style={[styles.invoicePill, { backgroundColor: isDark ? '#1E3A5F' : '#DBEAFE' }]}>
                            <Text style={[styles.invoicePillText, { color: colors.primary }]}>🧾 {item.invoiceNo}</Text>
                          </View>
                        ) : null}
                        {item.billAttachment || item.invoicePhoto ? (
                          <View style={[styles.invoicePill, { backgroundColor: isDark ? '#064E3B' : '#DCFCE7' }]}>
                            <Text style={[styles.invoicePillText, { color: '#15803D' }]}>
                              {item.billAttachment?.type === 'pdf' ? '📄 Bill PDF' : '📷 Bill Photo'}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={[styles.transactionDesc, { color: colors.textSecondary }]}>
                        {item.description}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.sourceTag,
                        {
                          backgroundColor:
                            item.source === 'quick_payment'
                              ? isDark ? '#3B2E0A' : '#FEF3C7'
                              : item.source === 'customer'
                              ? isDark ? '#1E3A5F' : '#DBEAFE'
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
                          ? '⚡ Quick'
                          : item.source === 'customer'
                          ? '👥 Customer'
                          : '🏢 Vendor'}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.transactionFooter}>
                    <Text style={[styles.transactionDate, { color: colors.textSecondary }]}>
                      {formatDate(item.date)} &bull;{' '}
                      <Text style={{ textTransform: 'capitalize' }}>{item.type}</Text>
                    </Text>
                    <Text
                      style={[
                        styles.transactionAmount,
                        {
                          color:
                            item.type === 'payment'
                              ? colors.purple
                              : item.type === 'credit'
                              ? colors.secondary
                              : colors.accent,
                        },
                      ]}
                    >
                      {item.type === 'payment' ? '- ' : '+ '}₹{' '}
                      {item.amount.toLocaleString('en-IN')}
                    </Text>
                  </View>
                </View>
              );
            })
          )}
        </View>

        <View style={styles.spacing} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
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
  exportButtonGroup: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  exportBtn: {
    flex: 1,
    minWidth: 95,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  exportBtnText: {
    color: '#fff',
    fontSize: 13,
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
    marginBottom: 14,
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
    paddingVertical: 4,
    borderRadius: 4,
  },
  sourceTagText: {
    fontSize: 11,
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
});
