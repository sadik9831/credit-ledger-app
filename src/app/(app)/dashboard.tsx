import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Modal, TextInput, Alert } from 'react-native';
import { useState, useEffect, useContext } from 'react';
import { db } from '../../firebaseConfig';
import { collection, query, where, onSnapshot, addDoc } from 'firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { useRouter } from 'expo-router';
import { InvoiceGeneratorModal } from '../../components/InvoiceGeneratorModal';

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
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [paymentData, setPaymentData] = useState({
    customerName: '',
    amount: '',
    description: '',
  });

  useEffect(() => {
    if (!user) return;

    // Fetch customers
    const customerQuery = query(
      collection(db, 'customers'),
      where('userId', '==', user.uid)
    );

    const unsubscribeCustomers = onSnapshot(customerQuery, (snapshot) => {
      const list: CustomerOption[] = [];
      snapshot.forEach((doc) => {
        const d = doc.data();
        list.push({ id: doc.id, name: d.name, phone: d.phone, place: d.place });
      });
      setCustomers(list);
      setStats((prev) => ({
        ...prev,
        totalCustomers: snapshot.size,
      }));
    });

    // Fetch vendors
    const vendorQuery = query(
      collection(db, 'vendors'),
      where('userId', '==', user.uid)
    );

    const unsubscribeVendors = onSnapshot(vendorQuery, (snapshot) => {
      setStats((prev) => ({
        ...prev,
        totalVendors: snapshot.size,
      }));
    });

    // Fetch customer transactions and calculate balance
    const customerTransQuery = query(
      collection(db, 'transactions'),
      where('userId', '==', user.uid)
    );

    const unsubscribeCustomerTrans = onSnapshot(customerTransQuery, (snapshot) => {
      let customerBalance = 0;
      snapshot.forEach((doc) => {
        const data = doc.data();
        if (data.type === 'credit') {
          customerBalance += data.amount || 0;
        } else if (data.type === 'payment') {
          customerBalance -= data.amount || 0;
        }
      });
      setStats((prev) => ({
        ...prev,
        totalCustomerBalance: customerBalance,
      }));
    });

    // Fetch vendor transactions and calculate balance
    const vendorTransQuery = query(
      collection(db, 'vendor_transactions'),
      where('userId', '==', user.uid)
    );

    const unsubscribeVendorTrans = onSnapshot(vendorTransQuery, (snapshot) => {
      let vendorBalance = 0;
      snapshot.forEach((doc) => {
        const data = doc.data();
        if (data.type === 'debit') {
          vendorBalance += data.amount || 0;
        } else if (data.type === 'payment') {
          vendorBalance -= data.amount || 0;
        }
      });
      setStats((prev) => ({
        ...prev,
        totalVendorBalance: vendorBalance,
      }));
    });

    return () => {
      unsubscribeCustomers();
      unsubscribeVendors();
      unsubscribeCustomerTrans();
      unsubscribeVendorTrans();
    };
  }, [user]);

  const viewReports = () => {
    router.push('/(app)/reports');
  };

  const recordPayment = () => {
    setShowPaymentModal(true);
  };

  const submitPayment = async () => {
    if (!paymentData.customerName.trim() || !paymentData.amount.trim()) {
      Alert.alert('Required', 'Please enter customer name and amount');
      return;
    }

    try {
      await addDoc(collection(db, 'quick_payments'), {
        userId: user?.uid,
        customerName: paymentData.customerName,
        type: 'payment',
        amount: parseFloat(paymentData.amount),
        description: paymentData.description || 'Quick payment from dashboard',
        date: new Date(),
        source: 'dashboard_quick_payment',
      });

      Alert.alert(
        'Payment Recorded',
        'Quick payment recorded successfully! It will appear in your Reports audit trail.'
      );
      setShowPaymentModal(false);
      setPaymentData({ customerName: '', amount: '', description: '' });
    } catch (error) {
      console.error('Error recording payment:', error);
      Alert.alert('Error', 'Error recording payment');
    }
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
          onPress={() => router.push('/(app)/customers')}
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

      {/* Quick Actions */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Quick Actions</Text>

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => setShowInvoiceModal(true)}
        >
          <View style={[styles.actionIcon, { backgroundColor: isDark ? '#1E3A5F' : colors.surfaceSecondary }]}>
            <Text style={styles.actionIconText}>🧾</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>Create Invoice</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Generate, print, or share PDF invoice
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={viewReports}
        >
          <View style={[styles.actionIcon, { backgroundColor: isDark ? '#1E3A5F' : colors.surfaceSecondary }]}>
            <Text style={styles.actionIconText}>📊</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>View Reports</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Audit trail & export statements
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={recordPayment}
        >
          <View style={[styles.actionIcon, { backgroundColor: isDark ? '#1E3A5F' : colors.surfaceSecondary }]}>
            <Text style={styles.actionIconText}>💳</Text>
          </View>
          <View style={styles.actionContent}>
            <Text style={[styles.actionTitle, { color: colors.text }]}>Record Payment</Text>
            <Text style={[styles.actionSubtitle, { color: colors.textSecondary }]}>
              Add instant payment entry
            </Text>
          </View>
          <Text style={[styles.arrow, { color: colors.primary }]}>›</Text>
        </TouchableOpacity>
      </View>

      {/* Summary Info */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Financial Summary</Text>
        <View style={[styles.summaryCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryLabel, { color: colors.text }]}>Total Receivable (Customers)</Text>
            <Text style={[styles.summaryAmount, { color: colors.secondary }]}>
              ₹ {Math.max(0, stats.totalCustomerBalance).toLocaleString('en-IN')}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryLabel, { color: colors.text }]}>Total Payable (Vendors)</Text>
            <Text style={[styles.summaryAmount, { color: colors.danger }]}>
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
                      ? colors.secondary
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

      {/* Quick Payment Modal */}
      <Modal visible={showPaymentModal} transparent animationType="slide">
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Record Quick Payment</Text>

            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="Customer Name"
              value={paymentData.customerName}
              onChangeText={(text) => setPaymentData({ ...paymentData, customerName: text })}
              placeholderTextColor="#999"
            />

            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="Amount (₹)"
              keyboardType="decimal-pad"
              value={paymentData.amount}
              onChangeText={(text) => setPaymentData({ ...paymentData, amount: text })}
              placeholderTextColor="#999"
            />

            <TextInput
              style={[
                styles.input,
                styles.textArea,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="Description (optional)"
              value={paymentData.description}
              onChangeText={(text) => setPaymentData({ ...paymentData, description: text })}
              multiline
              placeholderTextColor="#999"
            />

            <View style={styles.buttonGroup}>
              <TouchableOpacity
                style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => {
                  setShowPaymentModal(false);
                  setPaymentData({ customerName: '', amount: '', description: '' });
                }}
              >
                <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.submitButton, { backgroundColor: colors.primary }]}
                onPress={submitPayment}
              >
                <Text style={styles.submitButtonText}>Record Payment</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* In-App Invoice Generator Modal */}
      <InvoiceGeneratorModal
        visible={showInvoiceModal}
        onClose={() => setShowInvoiceModal(false)}
        customers={customers}
        userId={user?.uid}
      />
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
    color: '#E0E7FF',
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
    marginBottom: 24,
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
    marginBottom: 20,
  },
  input: {
    borderWidth: 1,
    padding: 12,
    marginBottom: 12,
    borderRadius: 8,
    fontSize: 14,
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: 'top',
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
});
