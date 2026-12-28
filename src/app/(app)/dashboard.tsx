import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Modal,
  TextInput,
  Alert,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { useState, useEffect, useContext } from 'react';
import { db } from '../../firebaseConfig';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  updateDoc,
  writeBatch,
} from '../../firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { useRouter } from 'expo-router';
import { InvoiceGeneratorModal } from '../../components/InvoiceGeneratorModal';
import { CounterSaleModal } from '../../components/stock/CounterSaleModal';
import { formatDate } from '../../utils/dateFilters';
import { CUSTOMER_LEDGER } from '../../utils/ledgerSync';
import { saveInBackground, previewPartyBalance } from '../../utils/offlineWrites';
import { BIN_DAYS, moveQuickPaymentToBin } from '../../utils/recycleBin';
import { ledgerAccountFor } from '../../utils/customerLinks';
import { MicButton, appendSpoken, micInBox } from '../../components/voice/MicButton';
import { SHOP_WORDS } from '../../utils/voiceText';
import { STOCK_ITEMS, formatRupees, needsAttention, summarizeStock, type StockItem, type StockSummary } from '../../utils/stock';

interface Stats {
  totalCustomers: number;
  totalVendors: number;
  totalCustomerBalance: number;
  totalVendorBalance: number;
}

interface CustomerOption {
  id: string;
  name: string;
  phone?: string;
  place?: string;
  currentBalance?: number;
  lastTransactionAt?: any;
  /** Linked billing name: its bills and payments go into this customer's account */
  ledgerCustomerId?: string;
  /** Prices for this customer include GST (else + GST) */
  pricesIncludeGst?: boolean;
}

interface QuickPaymentItem {
  id: string;
  customerId?: string | null;
  transactionId?: string | null;
  customerName: string;
  amount: number;
  description: string;
  date: any;
  type: string;
}

export default function DashboardScreen() {
  const { user } = useContext(AuthContext);
  const { colors, isDark } = useTheme();
  const { profile } = useBusiness();
  const router = useRouter();

  const [stats, setStats] = useState<Stats>({
    totalCustomers: 0,
    totalVendors: 0,
    totalCustomerBalance: 0,
    totalVendorBalance: 0,
  });
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [stockSummary, setStockSummary] = useState<StockSummary | null>(null);
  const [lowItemNames, setLowItemNames] = useState<string[]>([]);
  const [recentPayments, setRecentPayments] = useState<QuickPaymentItem[]>([]);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [showCounterSale, setShowCounterSale] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [editingPaymentItem, setEditingPaymentItem] = useState<QuickPaymentItem | null>(null);

  const [paymentData, setPaymentData] = useState({
    customerName: '',
    amount: '',
    description: '',
  });

  useEffect(() => {
    if (!user) return;

    // Fetch customers with pre-aggregated balances for instant render (<1s)
    const customerQuery = query(
      collection(db, 'customers'),
      where('userId', '==', user.uid)
    );

    const unsubscribeCustomers = onSnapshot(customerQuery, (snapshot) => {
      const list: CustomerOption[] = [];
      let totalCustomerBalance = 0;
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        const bal = typeof d.currentBalance === 'number' ? d.currentBalance : 0;
        totalCustomerBalance += bal;
        list.push({
          id: docSnap.id,
          name: d.name,
          phone: d.phone,
          place: d.place,
          currentBalance: bal,
          lastTransactionAt: d.lastTransactionAt,
          ledgerCustomerId: d.ledgerCustomerId,
          pricesIncludeGst: d.pricesIncludeGst === true,
        });
      });
      setCustomers(list);
      setStats((prev) => ({
        ...prev,
        totalCustomers: snapshot.size,
        totalCustomerBalance,
      }));

    });

    // Fetch vendors with pre-aggregated balances
    const vendorQuery = query(
      collection(db, 'vendors'),
      where('userId', '==', user.uid)
    );

    const unsubscribeVendors = onSnapshot(vendorQuery, (snapshot) => {
      let totalVendorBalance = 0;
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        const bal = typeof d.currentBalance === 'number' ? d.currentBalance : 0;
        totalVendorBalance += bal;
      });
      setStats((prev) => ({
        ...prev,
        totalVendors: snapshot.size,
        totalVendorBalance,
      }));

    });

    // Fetch quick payments
    const quickPaymentsQuery = query(
      collection(db, 'quick_payments'),
      where('userId', '==', user.uid)
    );

    const unsubscribeQuick = onSnapshot(quickPaymentsQuery, (snapshot) => {
      const list: QuickPaymentItem[] = [];
      snapshot.forEach((d) => {
        const data = d.data();
        list.push({
          id: d.id,
          customerId: data.customerId,
          transactionId: data.transactionId,
          customerName: data.customerName || 'Customer',
          amount: data.amount || 0,
          description: data.description || '',
          date: data.date,
          type: data.type || 'payment',
        });
      });
      // Sort newest first
      list.sort((a, b) => {
        const aT = a.date?.seconds || (a.date instanceof Date ? a.date.getTime() / 1000 : 0);
        const bT = b.date?.seconds || (b.date instanceof Date ? b.date.getTime() / 1000 : 0);
        return bT - aT;
      });
      setRecentPayments(list.slice(0, 5));
    });

    // Stock: number of items, value, and what is low
    const unsubscribeStock = onSnapshot(
      query(collection(db, STOCK_ITEMS), where('userId', '==', user.uid)),
      (snapshot) => {
        const items = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as StockItem);
        const summary = summarizeStock(items);
        setStockSummary(summary.itemCount + summary.serviceCount > 0 ? summary : null);
        setLowItemNames(
          items
            .filter(needsAttention)
            .map((i) => i.name)
        );
      }
    );

    return () => {
      unsubscribeCustomers();
      unsubscribeVendors();
      unsubscribeQuick();
      unsubscribeStock();
    };
  }, [user]);

  const viewReports = () => {
    router.push('/(app)/reports');
  };

  const openNewPaymentModal = () => {
    setEditingPaymentItem(null);
    setEditingPaymentId(null);
    setPaymentData({ customerName: '', amount: '', description: '' });
    setShowPaymentModal(true);
  };

  const openEditPaymentModal = (item: QuickPaymentItem) => {
    setEditingPaymentItem(item);
    setEditingPaymentId(item.id);
    setPaymentData({
      customerName: item.customerName,
      amount: item.amount.toString(),
      description: item.description,
    });
    setShowPaymentModal(true);
  };

  // Saves are not awaited: offline they are stored on the phone at once and uploaded later
  const submitPayment = () => {
    if (!paymentData.customerName.trim() || !paymentData.amount.trim()) {
      Alert.alert('Required', 'Please enter customer name and amount');
      return;
    }
    const parsedAmount = parseFloat(paymentData.amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      Alert.alert('Invalid', 'Please enter a valid amount');
      return;
    }

    // A linked billing name's payment goes into the account its bills are in (its owner)
    const matchedCustomer = ledgerAccountFor(
      customers,
      customers.find((c) => c.name.trim().toLowerCase() === paymentData.customerName.trim().toLowerCase())
    );

    try {
      if (editingPaymentItem) {
        saveInBackground(
          updateDoc(doc(db, 'quick_payments', editingPaymentItem.id), {
            customerName: paymentData.customerName.trim(),
            amount: parsedAmount,
            description: paymentData.description.trim() || 'Quick payment from dashboard',
          }),
          'payment'
        );

        if (editingPaymentItem.transactionId) {
          updateDoc(doc(db, 'transactions', editingPaymentItem.transactionId), {
            customerName: paymentData.customerName.trim(),
            amount: parsedAmount,
            description: paymentData.description.trim() || 'Payment received (Quick Record)',
            // Typed text is kept; blank lets the ledger sync write the payment split description
            autoDescription: !paymentData.description.trim(),
          }).catch((e) => console.log('Linked transaction not found or already removed:', e));

          // Balance shown at once; recalculated exactly by the background ledger sync when online
          previewPartyBalance(
            CUSTOMER_LEDGER,
            customers.find((c) => c.id === editingPaymentItem.customerId),
            { balance: -(parsedAmount - (Number(editingPaymentItem.amount) || 0)) }
          );
        }

        Alert.alert('Success', 'Quick payment updated successfully!');
      } else {
        const now = new Date();
        // Payment + its quick-payment record are saved together
        const batch = writeBatch(db);
        let createdTransactionId: string | null = null;
        if (matchedCustomer) {
          // Record directly in transactions so the customer ledger and balance update immediately!
          const transRef = doc(collection(db, 'transactions'));
          batch.set(transRef, {
            userId: user?.uid,
            customerId: matchedCustomer.id,
            customerName: matchedCustomer.name,
            type: 'payment',
            amount: parsedAmount,
            description: paymentData.description.trim() || 'Payment received (Quick Record)',
            autoDescription: !paymentData.description.trim(),
            date: now,
            createdAt: now,
            source: 'dashboard_quick_payment',
          });
          createdTransactionId = transRef.id;
        }

        batch.set(doc(collection(db, 'quick_payments')), {
          userId: user?.uid,
          customerId: matchedCustomer ? matchedCustomer.id : null,
          transactionId: createdTransactionId,
          customerName: paymentData.customerName.trim(),
          type: 'payment',
          amount: parsedAmount,
          description: paymentData.description.trim() || 'Quick payment from dashboard',
          date: now,
          createdAt: now,
          source: 'dashboard_quick_payment',
        });
        saveInBackground(batch.commit(), 'payment');

        if (matchedCustomer) {
          previewPartyBalance(CUSTOMER_LEDGER, matchedCustomer, { balance: -parsedAmount, count: 1, date: now });
        }

        Alert.alert(
          'Payment Recorded',
          matchedCustomer
            ? `Payment of ₹ ${parsedAmount} recorded and deducted from ${matchedCustomer.name}'s balance!`
            : 'Quick payment recorded successfully! It will appear in your Reports audit trail.'
        );
      }
      setShowPaymentModal(false);
      setEditingPaymentItem(null);
      setEditingPaymentId(null);
      setPaymentData({ customerName: '', amount: '', description: '' });
    } catch (error) {
      console.error('Error saving payment:', error);
      Alert.alert('Error', 'Error saving payment');
    }
  };

  const handleDeletePayment = (payment: QuickPaymentItem) => {
    Alert.alert(
      'Delete Quick Payment',
      `Are you sure you want to delete payment of ₹ ${payment.amount} for "${payment.customerName}"? It stays in the Recycle Bin for ${BIN_DAYS} days.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!user) return;
            try {
              await moveQuickPaymentToBin(user.uid, payment);
              if (payment.transactionId) {
                previewPartyBalance(
                  CUSTOMER_LEDGER,
                  customers.find((c) => c.id === payment.customerId),
                  { balance: Number(payment.amount) || 0, count: -1 }
                );
              }
              if (editingPaymentItem?.id === payment.id) {
                setShowPaymentModal(false);
                setEditingPaymentItem(null);
                setEditingPaymentId(null);
              }
              Alert.alert('Deleted', 'Payment record deleted and customer balance restored.');
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to delete');
            }
          },
        },
      ]
    );
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: colors.background }]} showsVerticalScrollIndicator={false}>
      {/* Header */}
      <View style={[styles.header, { backgroundColor: colors.primary }]}>
        <Text style={styles.headerTitle}>Welcome Back!</Text>
        <Text style={styles.headerSubtitle}>
          {profile.businessName ? `Managing ${profile.businessName}` : 'Manage your business effortlessly'}
        </Text>
      </View>

      {/* Main Stats Cards */}
      <View style={styles.statsGrid}>
        {/* Customers Card */}
        <TouchableOpacity
          style={[styles.statCard, { backgroundColor: colors.cardCustomer }]}
          onPress={() => router.push({ pathname: '/(app)/customers', params: { list: String(Date.now()) } })}
          activeOpacity={0.8}
        >
          <View style={styles.cardIcon}>
            <Text style={styles.cardIconText}>👥</Text>
          </View>
          <Text style={[styles.cardLabel, { color: colors.textSecondary }]}>Total Customers</Text>
          <Text style={[styles.cardValue, { color: colors.primary }]}>{stats.totalCustomers}</Text>
          <Text style={[styles.cardBalance, { color: colors.secondary }]}>
            ₹ {Math.abs(stats.totalCustomerBalance).toLocaleString('en-IN')}
          </Text>
          <Text style={[styles.cardSubText, { color: colors.textSecondary }]}>Receivables</Text>
        </TouchableOpacity>

        {/* Vendors Card */}
        <TouchableOpacity
          style={[styles.statCard, { backgroundColor: colors.cardVendor }]}
          onPress={() => router.push('/(app)/vendors')}
          activeOpacity={0.8}
        >
          <View style={styles.cardIcon}>
            <Text style={styles.cardIconText}>🏢</Text>
          </View>
          <Text style={[styles.cardLabel, { color: colors.textSecondary }]}>Total Vendors</Text>
          <Text style={[styles.cardValue, { color: colors.accent }]}>{stats.totalVendors}</Text>
          <Text style={[styles.cardBalance, { color: colors.accent }]}>
            ₹ {Math.abs(stats.totalVendorBalance).toLocaleString('en-IN')}
          </Text>
          <Text style={[styles.cardSubText, { color: colors.textSecondary }]}>Payables</Text>
        </TouchableOpacity>
      </View>

      {/* Stock: value and low-stock alert (shown once there are items) */}
      {stockSummary && (
        <View style={styles.section}>
          <TouchableOpacity
            style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={() => router.push({ pathname: '/(app)/stock', params: { list: String(Date.now()), filter: '' } })}
          >
            <View style={[styles.actionIcon, { backgroundColor: colors.primarySoft }]}>
              <Text style={styles.actionIconText}>📦</Text>
            </View>
            <View style={styles.actionContent}>
              <Text style={[styles.actionTitle, { color: colors.text }]}>
                Stock · {stockSummary.itemCount} items
              </Text>
              <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
                Stock value {formatRupees(Math.round(stockSummary.value))}
              </Text>
            </View>
            <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
          </TouchableOpacity>
          {lowItemNames.length > 0 && (
            <TouchableOpacity
              style={[styles.actionButton, { backgroundColor: colors.cardWarning, borderColor: colors.cardWarning }]}
              onPress={() =>
                router.push({ pathname: '/(app)/stock', params: { list: String(Date.now()), filter: 'attention' } })
              }
            >
              <View style={[styles.actionIcon, { backgroundColor: colors.surface }]}>
                <Text style={styles.actionIconText}>⚠️</Text>
              </View>
              <View style={styles.actionContent}>
                <Text style={[styles.actionTitle, { color: colors.text }]}>
                  {lowItemNames.length} item{lowItemNames.length === 1 ? '' : 's'} low on stock
                </Text>
                <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]} numberOfLines={1}>
                  {lowItemNames.slice(0, 3).join(', ')}
                  {lowItemNames.length > 3 ? ' …' : ''}
                </Text>
              </View>
              <Text style={[styles.arrow, { color: colors.accent }]}>›</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Quick Actions */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Quick Actions</Text>

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowInvoiceModal(true)}
        >
          <View style={[styles.actionIcon, { backgroundColor: colors.primarySoft }]}>
            <Text style={styles.actionIconText}>🧾</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>Create Invoice</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Sequential Indian FY numbering & PDF export
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>

        {stockSummary && (
          <TouchableOpacity
            style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={() => setShowCounterSale(true)}
          >
            <View style={[styles.actionIcon, { backgroundColor: colors.primarySoft }]}>
              <Text style={styles.actionIconText}>💵</Text>
            </View>
            <View style={styles.actionContent}>
              <Text style={[styles.actionTitle, { color: colors.text }]}>Counter Sale</Text>
              <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
                Cash / UPI sale without a bill · stock goes down
              </Text>
            </View>
            <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={viewReports}
        >
          <View style={[styles.actionIcon, { backgroundColor: colors.primarySoft }]}>
            <Text style={styles.actionIconText}>📊</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>View Reports</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Audit trail & export Excel / PDF / CSV
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={openNewPaymentModal}
        >
          <View style={[styles.actionIcon, { backgroundColor: isDark ? '#064E3B' : '#DCFCE7' }]}>
            <Text style={styles.actionIconText}>💳</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>Record Payment</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Instant payment entry (editable & deletable)
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>
      </View>

      {/* Recent Quick Payments Section (with Edit / Delete capability) */}
      {recentPayments.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 0 }]}>
              ⚡ Recent Quick Payments ({recentPayments.length})
            </Text>
            <TouchableOpacity onPress={viewReports}>
              <Text style={{ fontSize: 12, color: colors.primary, fontWeight: '600' }}>View All ›</Text>
            </TouchableOpacity>
          </View>

          {recentPayments.map((p) => (
            <View
              key={p.id}
              style={[
                styles.quickPaymentCard,
                { backgroundColor: colors.card, borderColor: colors.border, borderLeftColor: '#10B981', borderLeftWidth: 4 },
              ]}
            >
              <View style={{ flex: 1, marginRight: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                  <Text style={[styles.quickPayName, { color: colors.text }]}>{p.customerName}</Text>
                  <View style={[styles.quickPayBadge, { backgroundColor: isDark ? '#064E3B' : '#DCFCE7' }]}>
                    <Text style={{ fontSize: 10, color: '#15803D', fontWeight: '700' }}>✔ Paid</Text>
                  </View>
                </View>
                <Text style={[styles.quickPayDesc, { color: colors.textSecondary }]}>
                  {p.description || 'Quick Payment'} &bull; {formatDate(p.date)}
                </Text>
              </View>

              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Text style={[styles.quickPayAmount, { color: '#15803D' }]}>
                  ₹ {p.amount.toLocaleString('en-IN')}
                </Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <TouchableOpacity
                    style={[styles.quickActionIconBtn, { backgroundColor: colors.surfaceSecondary }]}
                    onPress={() => openEditPaymentModal(p)}
                  >
                    <Text style={{ fontSize: 12 }}>✏️ Edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.quickActionIconBtn, { backgroundColor: isDark ? '#451A1A' : '#FEE2E2' }]}
                    onPress={() => handleDeletePayment(p)}
                  >
                    <Text style={{ fontSize: 12, color: '#DC2626' }}>🗑️</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          ))}
        </View>
      )}

      {/* Financial Summary Info */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Financial Summary</Text>
        <View style={[styles.summaryCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryLabel, { color: colors.text }]}>Total Receivable (Customers)</Text>
            <Text style={[styles.summaryAmount, { color: '#B45309' }]}>
              ₹ {Math.max(0, stats.totalCustomerBalance).toLocaleString('en-IN')}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryLabel, { color: colors.text }]}>Total Payable (Vendors)</Text>
            <Text style={[styles.summaryAmount, { color: colors.accent }]}>
              ₹ {Math.max(0, stats.totalVendorBalance).toLocaleString('en-IN')}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryLabel, { color: colors.text, fontWeight: '700' }]}>Net Position</Text>
            <Text
              style={[
                styles.summaryAmount,
                {
                  color:
                    stats.totalCustomerBalance - stats.totalVendorBalance >= 0
                      ? '#15803D'
                      : colors.danger,
                },
              ]}
            >
              ₹ {(stats.totalCustomerBalance - stats.totalVendorBalance).toLocaleString('en-IN')}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.spacing} />

      {/* Quick Payment Add / Edit Modal */}
      <Modal visible={showPaymentModal} transparent animationType="slide" onRequestClose={() => setShowPaymentModal(false)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
        >
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {editingPaymentId ? '✏️ Edit Quick Payment' : '💳 Record Quick Payment'}
              </Text>

              {/* Quick Customer Selection Chips */}
              {customers.length > 0 && !editingPaymentId && (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6, fontWeight: '600' }}>
                    Quick Select Customer:
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {customers.slice(0, 8).map((c) => (
                      <TouchableOpacity
                        key={c.id}
                        style={[
                          styles.customerChip,
                          {
                            backgroundColor:
                              paymentData.customerName === c.name ? colors.primary : colors.surfaceSecondary,
                          },
                        ]}
                        onPress={() => setPaymentData({ ...paymentData, customerName: c.name })}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            color: paymentData.customerName === c.name ? '#fff' : colors.text,
                            fontWeight: '600',
                          }}
                        >
                          {c.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              )}

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Customer Name *"
                value={paymentData.customerName}
                onChangeText={(text) => setPaymentData({ ...paymentData, customerName: text })}
                placeholderTextColor="#999"
              />

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Amount (₹) *"
                keyboardType="decimal-pad"
                value={paymentData.amount}
                onChangeText={(text) => setPaymentData({ ...paymentData, amount: text })}
                placeholderTextColor="#999"
              />

              <View>
                <TextInput
                  style={[
                    styles.input,
                    styles.textArea,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text, paddingRight: 48 },
                  ]}
                  placeholder="Description (optional)"
                  value={paymentData.description}
                  onChangeText={(text) => setPaymentData({ ...paymentData, description: text })}
                  multiline
                  placeholderTextColor="#999"
                />
                <MicButton
                  title="Speak the description"
                  hint="e.g. paid by PhonePe"
                  hints={SHOP_WORDS}
                  accessibilityLabel="Speak the description"
                  onText={(text) => setPaymentData((data) => ({ ...data, description: appendSpoken(data.description, text) }))}
                  style={micInBox}
                />
              </View>

              <View style={styles.buttonGroup}>
                {editingPaymentItem && (
                  <TouchableOpacity
                    style={[styles.deleteButton, { backgroundColor: '#FEE2E2', borderColor: '#EF4444' }]}
                    onPress={() => handleDeletePayment(editingPaymentItem)}
                  >
                    <Text style={{ color: '#DC2626', fontWeight: 'bold' }}>🗑️ Delete</Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                  onPress={() => {
                    setShowPaymentModal(false);
                    setEditingPaymentId(null);
                    setPaymentData({ customerName: '', amount: '', description: '' });
                  }}
                >
                  <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.submitButton, { backgroundColor: colors.primary }]}
                  onPress={submitPayment}
                >
                  <Text style={styles.submitButtonText}>
                    {editingPaymentId ? 'Save Changes' : 'Record Payment'}
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* In-App Invoice Generator Modal */}
      <InvoiceGeneratorModal
        visible={showInvoiceModal}
        onClose={() => setShowInvoiceModal(false)}
        customers={customers}
        userId={user?.uid}
      />
      {showCounterSale && user && <CounterSaleModal userId={user.uid} onClose={() => setShowCounterSale(false)} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingBottom: 20,
  },
  header: {
    paddingHorizontal: 20,
    paddingVertical: 24,
    paddingTop: 16,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 4,
  },
  headerSubtitle: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.85)',
  },
  statsGrid: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    gap: 12,
    marginTop: -24,
    marginBottom: 20,
  },
  statCard: {
    flex: 1,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
  },
  cardIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  cardIconText: {
    fontSize: 24,
  },
  cardLabel: {
    fontSize: 12,
    marginBottom: 4,
  },
  cardValue: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 2,
  },
  cardBalance: {
    fontSize: 13,
    fontWeight: '700',
  },
  cardSubText: {
    fontSize: 11,
    marginTop: 2,
  },
  section: {
    paddingHorizontal: 16,
    marginBottom: 20,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 12,
  },
  actionButton: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    alignItems: 'center',
    borderWidth: 1,
  },
  actionIcon: {
    width: 44,
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  actionIconText: {
    fontSize: 22,
  },
  actionContent: {
    flex: 1,
  },
  actionTitle: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 2,
  },
  actionSubtitle: {
    fontSize: 12,
  },
  arrow: {
    fontSize: 20,
    fontWeight: '600',
  },
  quickPaymentCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 8,
  },
  quickPayName: {
    fontSize: 14,
    fontWeight: '700',
  },
  quickPayDesc: {
    fontSize: 11,
  },
  quickPayAmount: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  quickPayBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
  },
  quickActionIconBtn: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  customerChip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 16,
  },
  summaryCard: {
    borderRadius: 10,
    padding: 16,
    borderWidth: 1,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
  },
  summaryLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  summaryAmount: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  divider: {
    height: 1,
  },
  spacing: {
    height: 20,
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
    marginBottom: 16,
  },
  input: {
    borderWidth: 1,
    padding: 12,
    marginBottom: 12,
    borderRadius: 8,
    fontSize: 14,
  },
  textArea: {
    minHeight: 70,
    textAlignVertical: 'top',
  },
  buttonGroup: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  deleteButton: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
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
    flex: 1.4,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  submitButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 14,
  },
});
