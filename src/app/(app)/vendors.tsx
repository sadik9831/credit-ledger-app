import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  TextInput,
  Alert,
  Modal,
  ScrollView,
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
  addDoc,
  deleteDoc,
  doc,
  updateDoc,
  getDocs,
  increment,
} from 'firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { exportVendorStatementPDF } from '../../utils/pdfExport';
import {
  DATE_FILTER_OPTIONS,
  DateRange,
  isDateInRange,
  formatDate,
  getTransactionTimestamp,
  formatDateToYMD,
} from '../../utils/dateFilters';
import { BillAttachment, sanitizeBillAttachment } from '../../utils/billAttachment';
import {
  BillAttachmentPicker,
  BillAttachmentViewer,
} from '../../components/BillAttachmentSection';

interface Vendor {
  id: string;
  name: string;
  phone?: string;
  createdAt?: any;
  currentBalance?: number;
}

interface TransactionLineItem {
  name: string;
  quantity: number | string;
  price: number | string;
  total?: number;
}

interface Transaction {
  id: string;
  vendorId: string;
  type: 'debit' | 'payment';
  amount: number;
  description: string;
  date: any;
  createdAt?: any;
  invoiceNo?: string;
  invoiceDate?: string;
  items?: TransactionLineItem[];
  subtotal?: number;
  tax?: number;
  taxPercent?: number;
  discount?: number;
  grandTotal?: number;
  notes?: string;
  billAttachment?: BillAttachment | null;
  invoicePhoto?: string;
}

export default function VendorsScreen() {
  const { user } = useContext(AuthContext);
  const { colors, isDark } = useTheme();
  const { profile } = useBusiness();

  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedVendor, setSelectedVendor] = useState<Vendor | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dateFilter, setDateFilter] = useState<DateRange>('all');

  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditVendorModal, setShowEditVendorModal] = useState(false);
  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const [viewingTransaction, setViewingTransaction] = useState<Transaction | null>(null);
  const [editingTransactionId, setEditingTransactionId] = useState<string | null>(null);
  const [attachedBill, setAttachedBill] = useState<BillAttachment | null>(null);

  const [formData, setFormData] = useState({
    name: '',
    phone: '',
  });

  const [editVendorData, setEditVendorData] = useState({
    id: '',
    name: '',
    phone: '',
  });

  const [transactionData, setTransactionData] = useState({
    type: 'debit' as 'debit' | 'payment',
    amount: '',
    description: '',
    invoiceNo: '',
    date: formatDateToYMD(),
  });

  // Fetch vendors
  useEffect(() => {
    if (!user) return;

    const q = query(
      collection(db, 'vendors'),
      where('userId', '==', user.uid)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const vendorsList: Vendor[] = [];
      snapshot.forEach((docSnap) => {
        vendorsList.push({ id: docSnap.id, ...docSnap.data() } as Vendor);
      });
      setVendors(vendorsList);
    });

    return unsubscribe;
  }, [user]);

  // Fetch selected vendor transactions on-demand (only when a vendor is opened)
  useEffect(() => {
    if (!selectedVendor || !user) return;

    const q = query(
      collection(db, 'vendor_transactions'),
      where('vendorId', '==', selectedVendor.id)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Transaction[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as Transaction);
      });
      setTransactions(
        list.sort((a, b) => {
          const timeA = getTransactionTimestamp(a);
          const timeB = getTransactionTimestamp(b);
          if (timeB !== timeA) {
            return timeB - timeA;
          }
          return (b.id || '').localeCompare(a.id || '');
        })
      );
    });

    return unsubscribe;
  }, [selectedVendor, user]);

  const addVendor = async () => {
    if (!formData.name.trim()) {
      Alert.alert('Required', 'Please enter vendor name');
      return;
    }

    try {
      await addDoc(collection(db, 'vendors'), {
        userId: user?.uid,
        name: formData.name.trim(),
        phone: formData.phone.trim(),
        currentBalance: 0,
        createdAt: new Date(),
      });

      setFormData({ name: '', phone: '' });
      setShowAddModal(false);
      Alert.alert('Success', 'Vendor added successfully');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      Alert.alert('Error', errorMessage);
    }
  };

  const handleOpenEditVendor = (vendor: Vendor) => {
    setEditVendorData({
      id: vendor.id,
      name: vendor.name || '',
      phone: vendor.phone || '',
    });
    setShowEditVendorModal(true);
  };

  const handleSaveVendorDetails = async () => {
    if (!editVendorData.name.trim()) {
      Alert.alert('Required', 'Please enter vendor name');
      return;
    }

    try {
      await updateDoc(doc(db, 'vendors', editVendorData.id), {
        name: editVendorData.name.trim(),
        phone: editVendorData.phone.trim(),
      });

      if (selectedVendor?.id === editVendorData.id) {
        setSelectedVendor((prev) =>
          prev
            ? {
                ...prev,
                name: editVendorData.name.trim(),
                phone: editVendorData.phone.trim(),
              }
            : null
        );
      }

      setShowEditVendorModal(false);
      Alert.alert('Updated', 'Vendor details updated successfully');
    } catch (error) {
      console.error('Error updating vendor:', error);
      Alert.alert('Error', 'Failed to update vendor details');
    }
  };

  const addTransaction = async () => {
    if (!selectedVendor || !transactionData.amount.trim()) {
      Alert.alert('Required', 'Please enter amount');
      return;
    }

    const amt = parseFloat(transactionData.amount);
    if (isNaN(amt) || amt <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid positive amount');
      return;
    }

    try {
      const now = new Date();
      const txDate = transactionData.date.trim()
        ? new Date(transactionData.date.trim())
        : now;
      const sanitizedBill = sanitizeBillAttachment(attachedBill);
      const payload: any = {
        type: transactionData.type,
        amount: amt,
        description:
          transactionData.description.trim() ||
          (transactionData.type === 'debit' ? 'Purchase on Credit' : 'Payment Made'),
        ...(transactionData.invoiceNo.trim() ? { invoiceNo: transactionData.invoiceNo.trim() } : {}),
        billAttachment: sanitizedBill || null,
      };

      if (editingTransactionId) {
        const prevTx = transactions.find((t) => t.id === editingTransactionId);
        const prevImpact = prevTx ? (prevTx.type === 'debit' ? prevTx.amount : -prevTx.amount) : 0;
        const newImpact = transactionData.type === 'debit' ? amt : -amt;
        const delta = newImpact - prevImpact;

        await updateDoc(doc(db, 'vendor_transactions', editingTransactionId), {
          ...payload,
          date: isNaN(txDate.getTime()) ? now : txDate,
          updatedAt: now,
        });

        if (delta !== 0) {
          try {
            await updateDoc(doc(db, 'vendors', selectedVendor.id), {
              currentBalance: increment(delta),
            });
          } catch (e) {
            console.log('Error updating vendor currentBalance on edit:', e);
          }
        }

        Alert.alert('Updated', 'Transaction updated successfully');
        setEditingTransactionId(null);
      } else {
        await addDoc(collection(db, 'vendor_transactions'), {
          vendorId: selectedVendor.id,
          userId: user?.uid,
          date: isNaN(txDate.getTime()) ? now : txDate,
          createdAt: now,
          ...payload,
        });

        const delta = transactionData.type === 'debit' ? amt : -amt;
        try {
          await updateDoc(doc(db, 'vendors', selectedVendor.id), {
            currentBalance: increment(delta),
          });
        } catch (e) {
          console.log('Error updating vendor currentBalance on create:', e);
        }

        Alert.alert('Success', 'Transaction recorded with bill proof');
      }

      setTransactionData({ type: 'debit', amount: '', description: '', invoiceNo: '', date: formatDateToYMD() });
      setAttachedBill(null);
      setShowTransactionModal(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      Alert.alert('Error', errorMessage);
    }
  };

  const handleRecordPaymentMade = (debitTx: Transaction) => {
    const memo = debitTx.invoiceNo
      ? `Payment for Bill ${debitTx.invoiceNo}`
      : `Payment for ${debitTx.description || 'Goods Received'}`;

    const doCreatePayment = async () => {
      try {
        const now = new Date();
        const targetVendorId = selectedVendor?.id || debitTx.vendorId;
        await addDoc(collection(db, 'vendor_transactions'), {
          vendorId: targetVendorId,
          userId: user?.uid,
          type: 'payment',
          amount: debitTx.amount,
          description: memo,
          invoiceNo: debitTx.invoiceNo || '',
          date: now,
          createdAt: now,
        });

        try {
          await updateDoc(doc(db, 'vendors', targetVendorId), {
            currentBalance: increment(-debitTx.amount),
          });
        } catch (e) {
          console.log('Error updating vendor currentBalance on payment:', e);
        }

        setViewingTransaction(null);
        Alert.alert(
          'Payment Recorded! 🎉',
          `Payment of ₹${debitTx.amount.toLocaleString('en-IN')} has been recorded and deducted from vendor payable balance.`
        );
      } catch (err: any) {
        Alert.alert('Error', err.message || 'Could not record payment');
      }
    };

    Alert.alert(
      'Record Payment',
      `Record a new payment transaction of ₹${debitTx.amount.toLocaleString('en-IN')} to clear this purchase bill?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Create Payment', style: 'default', onPress: doCreatePayment },
      ]
    );
  };

  const deleteTransaction = (transactionId: string) => {
    const doDelete = async () => {
      try {
        const txToDelete = transactions.find((t) => t.id === transactionId);
        await deleteDoc(doc(db, 'vendor_transactions', transactionId));

        if (txToDelete && selectedVendor) {
          const delta = txToDelete.type === 'debit' ? -txToDelete.amount : txToDelete.amount;
          try {
            await updateDoc(doc(db, 'vendors', selectedVendor.id), {
              currentBalance: increment(delta),
            });
          } catch (e) {
            console.log('Error updating vendor currentBalance on delete:', e);
          }
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'An error occurred';
        Alert.alert('Error', errorMessage);
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm('Are you sure you want to delete this vendor transaction?')) {
        doDelete();
      }
    } else {
      Alert.alert('Delete Transaction', 'Are you sure you want to delete this transaction?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: doDelete },
      ]);
    }
  };

  const editTransaction = (transaction: Transaction) => {
    setEditingTransactionId(transaction.id);
    setTransactionData({
      type: transaction.type,
      amount: transaction.amount.toString(),
      description: transaction.description,
      invoiceNo: transaction.invoiceNo || '',
      date: formatDateToYMD(transaction.date),
    });
    setAttachedBill(
      transaction.billAttachment ||
        (transaction.invoicePhoto
          ? {
              type: 'image',
              name: 'Bill_Photo.jpg',
              data: transaction.invoicePhoto,
              mimeType: 'image/jpeg',
            }
          : null)
    );
    setShowTransactionModal(true);
  };

  const deleteVendor = (vendorId: string, vendorName: string) => {
    const doDelete = async () => {
      try {
        await deleteDoc(doc(db, 'vendors', vendorId));
        const transQuery = query(
          collection(db, 'vendor_transactions'),
          where('vendorId', '==', vendorId)
        );
        const transSnapshot = await getDocs(transQuery);
        transSnapshot.forEach(async (docSnap) => {
          await deleteDoc(docSnap.ref);
        });

        if (selectedVendor?.id === vendorId) {
          setSelectedVendor(null);
        }
        Alert.alert('Deleted', `${vendorName} and related records were deleted.`);
      } catch (error) {
        console.error('Error deleting vendor:', error);
        Alert.alert('Error', 'Error deleting vendor');
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`Delete ${vendorName} and all records? This cannot be undone.`)) {
        doDelete();
      }
    } else {
      Alert.alert(
        'Delete Vendor',
        `Delete ${vendorName} and all associated records? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: doDelete },
        ]
      );
    }
  };

  const filteredVendors = vendors.filter(
    (v) =>
      v.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (v.phone && v.phone.includes(searchQuery))
  );

  const filteredTransactions = transactions.filter((t) =>
    isDateInRange(t.date, dateFilter)
  );

  const calculateVendorBalance = (items: Transaction[]) => {
    let balance = 0;
    items.forEach((t) => {
      if (t.type === 'debit') balance += t.amount;
      else balance -= t.amount;
    });
    return balance;
  };

  // Vendor Details View
  if (selectedVendor) {
    const totalBalance = calculateVendorBalance(transactions);

    const handleExportPDF = async () => {
      await exportVendorStatementPDF(
        selectedVendor,
        filteredTransactions,
        totalBalance,
        profile
      );
    };

    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: colors.primary }]}>
          <TouchableOpacity onPress={() => setSelectedVendor(null)} style={styles.backButton}>
            <Text style={styles.backArrow}>‹ Back</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>{selectedVendor.name}</Text>
            <Text style={styles.headerSubtitle}>
              {selectedVendor.phone ? `📞 ${selectedVendor.phone}` : 'No phone specified'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.headerEditBtn}
            onPress={() => handleOpenEditVendor(selectedVendor)}
          >
            <Text style={styles.headerEditBtnText}>✏️ Edit</Text>
          </TouchableOpacity>
        </View>

        <ScrollView showsVerticalScrollIndicator={false}>
          {/* Payable Balance Card */}
          <View
            style={[
              styles.balanceCard,
              {
                backgroundColor: colors.card,
                borderLeftColor:
                  totalBalance > 0
                    ? colors.accent
                    : totalBalance < 0
                    ? colors.secondary
                    : colors.border,
              },
            ]}
          >
            <Text style={[styles.balanceLabel, { color: colors.textSecondary }]}>
              Total Net Payable
            </Text>
            <Text
              style={[
                styles.balanceAmount,
                {
                  color:
                    totalBalance > 0
                      ? colors.accent
                      : totalBalance < 0
                      ? colors.secondary
                      : colors.textSecondary,
                },
              ]}
            >
              ₹ {Math.abs(totalBalance).toLocaleString('en-IN')}
            </Text>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor:
                    totalBalance > 0
                      ? colors.cardWarning
                      : totalBalance < 0
                      ? colors.cardVendor
                      : colors.surfaceSecondary,
                },
              ]}
            >
              <Text
                style={[
                  styles.balanceStatus,
                  {
                    color:
                      totalBalance > 0
                        ? colors.accent
                        : totalBalance < 0
                        ? colors.secondary
                        : colors.textSecondary,
                  },
                ]}
              >
                {totalBalance > 0
                  ? '⬆ You Owe Vendor'
                  : totalBalance < 0
                  ? '⬇ Vendor Owes You'
                  : '✔ Balance Settled'}
              </Text>
            </View>
          </View>

          {/* Action Tools */}
          <View style={styles.actionToolsContainer}>
            <TouchableOpacity
              style={[styles.toolBtn, { backgroundColor: colors.accent }]}
              onPress={handleExportPDF}
            >
              <Text style={styles.toolBtnText}>📄 Export PDF Statement</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.toolBtn, { backgroundColor: colors.secondary }]}
              onPress={() => {
                setEditingTransactionId(null);
                setAttachedBill(null);
                setTransactionData({ type: 'debit', amount: '', description: '', invoiceNo: '', date: formatDateToYMD() });
                setShowTransactionModal(true);
              }}
            >
              <Text style={styles.toolBtnText}>+ Record Transaction</Text>
            </TouchableOpacity>
          </View>

          {/* Date Filter Pills */}
          <View style={styles.filterPillsContainer}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
              {DATE_FILTER_OPTIONS.map((opt) => {
                const isActive = dateFilter === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: isActive ? colors.accent : colors.card,
                        borderColor: isActive ? colors.accent : colors.border,
                      },
                    ]}
                    onPress={() => setDateFilter(opt.id)}
                  >
                    <Text
                      style={[
                        styles.filterPillText,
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

          {/* Ledger Section Header */}
          <View style={styles.ledgerHeader}>
            <View>
              <Text style={[styles.ledgerTitle, { color: colors.text }]}>Transaction History</Text>
              <Text style={{ fontSize: 12, color: colors.textSecondary }}>
                Showing {filteredTransactions.length} of {transactions.length} entries
              </Text>
            </View>
          </View>

          {/* Transactions List */}
          <View style={styles.listContent}>
            {filteredTransactions.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {transactions.length === 0
                    ? 'No vendor transactions yet.'
                    : 'No transactions in this date filter.'}
                </Text>
              </View>
            ) : (
              filteredTransactions.map((item) => (
                <View key={item.id} style={styles.transactionRow}>
                  <TouchableOpacity
                    style={[
                      styles.transaction,
                      {
                        backgroundColor: colors.card,
                        borderLeftColor:
                          item.type === 'debit' ? colors.accent : colors.purple,
                      },
                    ]}
                    onPress={() => setViewingTransaction(item)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.transactionInfo}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 2 }}>
                        <Text style={[styles.transactionDesc, { color: colors.text }]}>
                          {item.description}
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
                      <Text style={[styles.transactionDate, { color: colors.textSecondary }]}>
                        {formatDate(item.date)} &bull;{' '}
                        {item.type === 'debit' ? 'Purchase (Payable)' : 'Payment Made'}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.transactionAmount,
                        {
                          color:
                            item.type === 'debit' ? colors.accent : colors.purple,
                        },
                      ]}
                    >
                      {item.type === 'debit' ? '+' : '-'} ₹ {item.amount.toLocaleString('en-IN')}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.deleteButtonRed,
                      {
                        backgroundColor: colors.dangerBg,
                        borderColor: colors.dangerBorder,
                      },
                    ]}
                    onPress={() => deleteTransaction(item.id)}
                    activeOpacity={0.6}
                  >
                    <Text style={[styles.deleteButtonRedText, { color: colors.danger }]}>✕</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </View>

          <View style={{ height: 40 }} />
        </ScrollView>

        {/* Transaction Details Modal */}
        <Modal visible={viewingTransaction !== null} transparent animationType="fade">
          <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
            <View style={[styles.modalContent, styles.detailsModalContent, { backgroundColor: colors.surface }]}>
              {viewingTransaction && (
                <>
                  <View style={styles.detailModalHeader}>
                    <Text style={[styles.modalTitle, { color: colors.text }]}>Transaction Details</Text>
                    <TouchableOpacity onPress={() => setViewingTransaction(null)} style={styles.closeModalBtn}>
                      <Text style={{ fontSize: 18, color: colors.textSecondary }}>✕</Text>
                    </TouchableOpacity>
                  </View>

                  <ScrollView
                    style={styles.detailsScrollBody}
                    showsVerticalScrollIndicator={true}
                    nestedScrollEnabled={true}
                  >
                    {/* Amount and Type Badge */}
                    <View
                      style={[
                        styles.detailHeroBox,
                        {
                          backgroundColor:
                            viewingTransaction.type === 'debit'
                              ? colors.cardWarning
                              : colors.cardVendor,
                          borderColor:
                            viewingTransaction.type === 'debit' ? colors.accent : colors.secondary,
                        },
                      ]}
                    >
                      <Text style={[styles.detailHeroLabel, { color: colors.textSecondary }]}>
                        {viewingTransaction.type === 'debit' ? 'PURCHASE / PAYABLE' : 'PAYMENT MADE'}
                      </Text>
                      <Text
                        style={[
                          styles.detailHeroAmount,
                          { color: viewingTransaction.type === 'debit' ? colors.accent : colors.secondary },
                        ]}
                      >
                        {viewingTransaction.type === 'debit' ? '+' : '-'} ₹ {viewingTransaction.amount.toLocaleString('en-IN')}
                      </Text>
                    </View>

                    {/* Official Invoice Banner if invoiceNo is present */}
                    {viewingTransaction.invoiceNo ? (
                      <View
                        style={[
                          styles.invoiceBannerBox,
                          {
                            backgroundColor: isDark ? '#1E3A5F' : '#EFF6FF',
                            borderColor: colors.primary,
                          },
                        ]}
                      >
                        <View style={styles.invoiceBannerHeader}>
                          <Text style={[styles.invoiceBannerTitle, { color: colors.primary }]}>
                            🧾 BILL / INVOICE REF
                          </Text>
                          <View style={[styles.invoiceBadge, { backgroundColor: colors.primary }]}>
                            <Text style={styles.invoiceBadgeText}>{viewingTransaction.invoiceNo}</Text>
                          </View>
                        </View>
                        {viewingTransaction.invoiceDate ? (
                          <Text style={[styles.invoiceBannerDate, { color: colors.textSecondary }]}>
                            📅 Bill Date: <Text style={{ fontWeight: '600', color: colors.text }}>{viewingTransaction.invoiceDate}</Text>
                          </Text>
                        ) : null}
                      </View>
                    ) : null}

                    {/* Key-Value Details */}
                    <View style={styles.detailRow}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Vendor:</Text>
                      <Text style={[styles.detailValue, { color: colors.text, fontWeight: '700' }]}>
                        {selectedVendor.name}
                      </Text>
                    </View>

                    <View style={styles.detailRow}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Date & Time:</Text>
                      <Text style={[styles.detailValue, { color: colors.text }]}>
                        {formatDate(viewingTransaction.date)}
                      </Text>
                    </View>

                    <View style={styles.detailRow}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Type:</Text>
                      <Text
                        style={[
                          styles.detailValue,
                          {
                            color: viewingTransaction.type === 'debit' ? colors.accent : colors.secondary,
                            fontWeight: '600',
                          },
                        ]}
                      >
                        {viewingTransaction.type === 'debit' ? 'Purchase (Payable to vendor)' : 'Payment (Paid to vendor)'}
                      </Text>
                    </View>

                    <View style={[styles.detailRow, { alignItems: 'flex-start' }]}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Description:</Text>
                      <Text style={[styles.detailValue, { color: colors.text, flex: 1, textAlign: 'right' }]}>
                        {viewingTransaction.description || 'No description recorded'}
                      </Text>
                    </View>

                    {/* Product / Line Items Breakdown Table if available */}
                    {viewingTransaction.items && viewingTransaction.items.length > 0 ? (
                      <View style={[styles.itemsCard, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border }]}>
                        <View style={styles.itemsCardHeader}>
                          <Text style={[styles.itemsCardTitle, { color: colors.text }]}>
                            📦 Product / Goods Details ({viewingTransaction.items.length} {viewingTransaction.items.length === 1 ? 'item' : 'items'})
                          </Text>
                        </View>

                        {/* Table Header */}
                        <View style={[styles.itemTableHeader, { borderBottomColor: colors.border }]}>
                          <Text style={[styles.itemColHeader, { flex: 2, color: colors.textSecondary }]}>ITEM / PRODUCT</Text>
                          <Text style={[styles.itemColHeader, { flex: 1.2, textAlign: 'center', color: colors.textSecondary }]}>QTY × RATE</Text>
                          <Text style={[styles.itemColHeader, { flex: 1.2, textAlign: 'right', color: colors.textSecondary }]}>TOTAL</Text>
                        </View>

                        {/* Line Items List */}
                        {viewingTransaction.items.map((it, idx) => {
                          const qty = Number(it.quantity) || 1;
                          const price = Number(it.price) || 0;
                          const lineTotal = it.total !== undefined ? it.total : qty * price;
                          return (
                            <View
                              key={idx}
                              style={[
                                styles.itemTableRow,
                                {
                                  borderBottomColor: colors.border,
                                  backgroundColor: idx % 2 === 0 ? 'transparent' : isDark ? '#1E293B' : '#F8FAFC',
                                },
                              ]}
                            >
                              <View style={{ flex: 2, paddingRight: 6 }}>
                                <Text style={[styles.itemNameText, { color: colors.text }]} numberOfLines={2}>
                                  {it.name || `Item #${idx + 1}`}
                                </Text>
                              </View>
                              <Text style={[styles.itemQtyPriceText, { flex: 1.2, textAlign: 'center', color: colors.textSecondary }]}>
                                {qty} × ₹{price.toLocaleString('en-IN')}
                              </Text>
                              <Text style={[styles.itemTotalText, { flex: 1.2, textAlign: 'right', color: colors.text }]}>
                                ₹ {lineTotal.toLocaleString('en-IN')}
                              </Text>
                            </View>
                          );
                        })}

                        {/* Calculations Breakdown */}
                        <View style={styles.breakdownBox}>
                          {viewingTransaction.subtotal !== undefined && viewingTransaction.subtotal > 0 ? (
                            <View style={styles.breakdownRow}>
                              <Text style={[styles.breakdownLabel, { color: colors.textSecondary }]}>Subtotal</Text>
                              <Text style={[styles.breakdownVal, { color: colors.text }]}>
                                ₹ {viewingTransaction.subtotal.toLocaleString('en-IN')}
                              </Text>
                            </View>
                          ) : null}

                          {viewingTransaction.tax !== undefined && viewingTransaction.tax > 0 ? (
                            <View style={styles.breakdownRow}>
                              <Text style={[styles.breakdownLabel, { color: colors.textSecondary }]}>
                                Tax {viewingTransaction.taxPercent ? `(${viewingTransaction.taxPercent}%)` : ''}
                              </Text>
                              <Text style={[styles.breakdownVal, { color: colors.text }]}>
                                + ₹ {viewingTransaction.tax.toLocaleString('en-IN')}
                              </Text>
                            </View>
                          ) : null}

                          {viewingTransaction.discount !== undefined && viewingTransaction.discount > 0 ? (
                            <View style={styles.breakdownRow}>
                              <Text style={[styles.breakdownLabel, { color: colors.textSecondary }]}>Discount</Text>
                              <Text style={[styles.breakdownVal, { color: colors.danger }]}>
                                - ₹ {viewingTransaction.discount.toLocaleString('en-IN')}
                              </Text>
                            </View>
                          ) : null}

                          <View style={[styles.breakdownRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6, marginTop: 4 }]}>
                            <Text style={[styles.breakdownGrandLabel, { color: colors.text }]}>Grand Total</Text>
                            <Text style={[styles.breakdownGrandVal, { color: colors.accent }]}>
                              ₹ {(viewingTransaction.grandTotal || viewingTransaction.amount).toLocaleString('en-IN')}
                            </Text>
                          </View>
                        </View>
                      </View>
                    ) : null}

                    {/* Notes if recorded */}
                    {viewingTransaction.notes ? (
                      <View style={[styles.notesBox, { backgroundColor: isDark ? '#1E293B' : '#FEF9C3', borderColor: isDark ? '#334155' : '#FDE047' }]}>
                        <Text style={[styles.notesTitle, { color: isDark ? '#F8FAFC' : '#854D0E' }]}>📝 Notes:</Text>
                        <Text style={[styles.notesText, { color: isDark ? '#CBD5E1' : '#713F12' }]}>
                          {viewingTransaction.notes}
                        </Text>
                      </View>
                    ) : null}

                    {/* Attached Bill / Verification Proof */}
                    <BillAttachmentViewer
                      attachment={
                        viewingTransaction.billAttachment ||
                        (viewingTransaction.invoicePhoto
                          ? {
                              type: 'image',
                              name: 'Bill_Photo.jpg',
                              data: viewingTransaction.invoicePhoto,
                              mimeType: 'image/jpeg',
                            }
                          : null)
                      }
                      colors={colors}
                      isDark={isDark}
                    />

                    <View style={{ height: 10 }} />
                  </ScrollView>

                  {/* Mark as Paid / Record Payment Made Quick Action for Debit/Purchase */}
                  {viewingTransaction.type === 'debit' && (
                    <TouchableOpacity
                      style={[
                        styles.markPaidBtn,
                        { backgroundColor: isDark ? '#065F46' : '#10B981' },
                      ]}
                      onPress={() => handleRecordPaymentMade(viewingTransaction)}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.markPaidBtnText}>
                        💸 Record Payment Made (Clear Bill - ₹{viewingTransaction.amount.toLocaleString('en-IN')})
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* Action Buttons: Edit, Delete */}
                  <View style={styles.detailActionRow}>
                    <TouchableOpacity
                      style={[
                        styles.detailActionBtn,
                        { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder, borderWidth: 1 },
                      ]}
                      onPress={() => {
                        const id = viewingTransaction.id;
                        setViewingTransaction(null);
                        deleteTransaction(id);
                      }}
                    >
                      <Text style={[styles.detailActionBtnText, { color: colors.danger }]}>🗑️ Delete</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.detailActionBtn, { backgroundColor: colors.primary }]}
                      onPress={() => {
                        const tx = viewingTransaction;
                        setViewingTransaction(null);
                        editTransaction(tx);
                      }}
                    >
                      <Text style={[styles.detailActionBtnText, { color: '#fff' }]}>✏️ Edit Transaction</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
            </View>
          </View>
        </Modal>

        {/* Edit Vendor Details Modal */}
        <Modal visible={showEditVendorModal} transparent animationType="slide">
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
          >
            <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
              <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <Text style={[styles.modalTitle, { color: colors.text }]}>Edit Vendor Details</Text>
                <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
                  Modify vendor or supplier name and phone number.
                </Text>

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Vendor / Supplier Name *</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Vendor Name *"
                  value={editVendorData.name}
                  onChangeText={(text) => setEditVendorData({ ...editVendorData, name: text })}
                  placeholderTextColor="#999"
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone Number</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Phone Number (e.g. 9876543210)"
                  value={editVendorData.phone}
                  onChangeText={(text) => setEditVendorData({ ...editVendorData, phone: text })}
                  keyboardType="phone-pad"
                  placeholderTextColor="#999"
                />

                <View style={styles.buttonGroup}>
                  <TouchableOpacity
                    style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                    onPress={() => setShowEditVendorModal(false)}
                  >
                    <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.submitButton, { backgroundColor: colors.primary }]}
                    onPress={handleSaveVendorDetails}
                  >
                    <Text style={styles.submitButtonText}>Update Details</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>

        {/* Add/Edit Transaction Modal */}
        <Modal visible={showTransactionModal} transparent animationType="slide">
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
          >
            <View style={[styles.modalContent, { backgroundColor: colors.surface, maxHeight: '90%' }]}>
              <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <Text style={[styles.modalTitle, { color: colors.text }]}>
                  {editingTransactionId ? 'Edit Vendor Transaction' : 'Add Vendor Transaction'}
                </Text>

                <View style={styles.typeButtons}>
                  <TouchableOpacity
                    style={[
                      styles.typeButton,
                      { borderColor: colors.border },
                      transactionData.type === 'debit' && {
                        backgroundColor: colors.accent,
                        borderColor: colors.accent,
                      },
                    ]}
                    onPress={() => setTransactionData({ ...transactionData, type: 'debit' })}
                  >
                    <Text
                      style={[
                        styles.typeButtonText,
                        { color: colors.text },
                        transactionData.type === 'debit' && { color: '#fff', fontWeight: 'bold' },
                      ]}
                    >
                      + Purchase (Goods Received)
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.typeButton,
                      { borderColor: colors.border },
                      transactionData.type === 'payment' && {
                        backgroundColor: colors.secondary,
                        borderColor: colors.secondary,
                      },
                    ]}
                    onPress={() => setTransactionData({ ...transactionData, type: 'payment' })}
                  >
                    <Text
                      style={[
                        styles.typeButtonText,
                        { color: colors.text },
                        transactionData.type === 'payment' && { color: '#fff', fontWeight: 'bold' },
                      ]}
                    >
                      - Payment Made
                    </Text>
                  </TouchableOpacity>
                </View>

                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Amount (₹)"
                  keyboardType="decimal-pad"
                  value={transactionData.amount}
                  onChangeText={(text) => setTransactionData({ ...transactionData, amount: text })}
                  placeholderTextColor="#999"
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  Transaction Date (YYYY-MM-DD)
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="YYYY-MM-DD (e.g. 2026-11-15)"
                  value={transactionData.date}
                  onChangeText={(text) => setTransactionData({ ...transactionData, date: text })}
                  placeholderTextColor="#999"
                />

                <TextInput
                  style={[
                    styles.input,
                    styles.textArea,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Description (e.g. Raw Material Batch #4, Bill #982)"
                  value={transactionData.description}
                  onChangeText={(text) => setTransactionData({ ...transactionData, description: text })}
                  multiline
                  placeholderTextColor="#999"
                />

                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Bill / Invoice No (optional, e.g. E-INV/2026-27/001)"
                  value={transactionData.invoiceNo}
                  onChangeText={(text) => setTransactionData({ ...transactionData, invoiceNo: text })}
                  placeholderTextColor="#999"
                />

                {/* Optional Bill Attachment Picker */}
                <BillAttachmentPicker
                  attachment={attachedBill}
                  onAttachmentChange={setAttachedBill}
                  colors={colors}
                  isDark={isDark}
                />

                <View style={styles.buttonGroup}>
                  <TouchableOpacity
                    style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                    onPress={() => {
                      setShowTransactionModal(false);
                      setEditingTransactionId(null);
                      setAttachedBill(null);
                      setTransactionData({ type: 'debit', amount: '', description: '', invoiceNo: '', date: formatDateToYMD() });
                    }}
                  >
                    <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.submitButton, { backgroundColor: colors.accent }]}
                    onPress={addTransaction}
                  >
                    <Text style={styles.submitButtonText}>
                      {editingTransactionId ? 'Update' : 'Save'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      </View>
    );
  }

  // Vendors Directory Screen
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Vendor Directory</Text>
            <Text style={{ fontSize: 12, color: colors.textSecondary }}>
              {vendors.length} total suppliers & vendors
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.addButton, { backgroundColor: colors.accent }]}
            onPress={() => setShowAddModal(true)}
          >
            <Text style={styles.addButtonText}>+ Add Vendor</Text>
          </TouchableOpacity>
        </View>

        <TextInput
          style={[
            styles.searchInput,
            { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
          ]}
          placeholder="🔍 Search vendor by name or phone..."
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholderTextColor="#999"
        />

        <FlatList
          data={filteredVendors}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => {
            const bal = typeof item.currentBalance === 'number' ? item.currentBalance : 0;
            return (
              <View style={styles.vendorRow}>
                <TouchableOpacity
                  style={[
                    styles.vendorCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                  ]}
                  onPress={() => setSelectedVendor(item)}
                  activeOpacity={0.7}
                >
                  <View style={styles.vendorHeader}>
                    <Text style={[styles.vendorName, { color: colors.text }]}>{item.name}</Text>
                    <Text style={[styles.vendorPhone, { color: colors.textSecondary }]}>
                      {item.phone || 'No phone'}
                    </Text>
                  </View>

                  <View style={styles.vendorBalanceBox}>
                    <Text
                      style={[
                        styles.vendorBalanceText,
                        {
                          color:
                            bal > 0
                              ? colors.accent
                              : bal < 0
                              ? colors.secondary
                              : colors.textSecondary,
                        },
                      ]}
                    >
                      {bal !== 0 ? `₹${Math.abs(bal).toLocaleString('en-IN')}` : 'Settled'}
                    </Text>
                    <Text style={[styles.vendorBalanceLabel, { color: colors.textSecondary }]}>
                      {bal > 0 ? 'Payable' : bal < 0 ? 'They Owe' : ''}
                    </Text>
                  </View>

                  <Text style={[styles.viewArrow, { color: colors.primary }]}>›</Text>
                </TouchableOpacity>

                {/* Edit Vendor Button */}
                <TouchableOpacity
                  style={[
                    styles.editButtonSmall,
                    {
                      backgroundColor: colors.surfaceSecondary,
                      borderColor: colors.border,
                    },
                  ]}
                  onPress={() => handleOpenEditVendor(item)}
                  activeOpacity={0.6}
                >
                  <Text style={{ fontSize: 13 }}>✏️</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.deleteButtonRed,
                    {
                      backgroundColor: colors.dangerBg,
                      borderColor: colors.dangerBorder,
                    },
                  ]}
                  onPress={() => deleteVendor(item.id, item.name)}
                >
                  <Text style={[styles.deleteButtonRedText, { color: colors.danger }]}>✕</Text>
                </TouchableOpacity>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                {searchQuery ? 'No matching vendors found' : 'No vendors yet. Tap "+ Add Vendor" to create one!'}
              </Text>
            </View>
          }
          contentContainerStyle={{ paddingBottom: 20 }}
        />
      </View>

      {/* Add Vendor Modal */}
      <Modal visible={showAddModal} transparent animationType="slide">
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
        >
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: colors.text }]}>Add New Vendor</Text>

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Vendor / Supplier Name *"
                value={formData.name}
                onChangeText={(text) => setFormData({ ...formData, name: text })}
                placeholderTextColor="#999"
              />

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Phone Number (e.g. 9876543210)"
                value={formData.phone}
                onChangeText={(text) => setFormData({ ...formData, phone: text })}
                keyboardType="phone-pad"
                placeholderTextColor="#999"
              />

              <View style={styles.buttonGroup}>
                <TouchableOpacity
                  style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                  onPress={() => setShowAddModal(false)}
                >
                  <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.submitButton, { backgroundColor: colors.accent }]}
                  onPress={addVendor}
                >
                  <Text style={styles.submitButtonText}>Save Vendor</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Edit Vendor Modal in Directory view */}
      <Modal visible={showEditVendorModal} transparent animationType="slide">
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
        >
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: colors.text }]}>Edit Vendor Details</Text>
              <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
                Modify vendor or supplier name and phone number.
              </Text>

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Vendor / Supplier Name *</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Vendor Name *"
                value={editVendorData.name}
                onChangeText={(text) => setEditVendorData({ ...editVendorData, name: text })}
                placeholderTextColor="#999"
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone Number</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Phone Number (e.g. 9876543210)"
                value={editVendorData.phone}
                onChangeText={(text) => setEditVendorData({ ...editVendorData, phone: text })}
                keyboardType="phone-pad"
                placeholderTextColor="#999"
              />

              <View style={styles.buttonGroup}>
                <TouchableOpacity
                  style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                  onPress={() => setShowEditVendorModal(false)}
                >
                  <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.submitButton, { backgroundColor: colors.primary }]}
                  onPress={handleSaveVendorDetails}
                >
                  <Text style={styles.submitButtonText}>Update Details</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  section: {
    padding: 16,
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  searchInput: {
    borderWidth: 1,
    padding: 12,
    marginBottom: 16,
    borderRadius: 8,
    fontSize: 14,
  },
  vendorRow: {
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  vendorCard: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
  },
  vendorHeader: {
    flex: 1,
  },
  vendorName: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  vendorPhone: {
    fontSize: 12,
  },
  vendorBalanceBox: {
    alignItems: 'flex-end',
    marginRight: 10,
  },
  vendorBalanceText: {
    fontSize: 14,
    fontWeight: '700',
  },
  vendorBalanceLabel: {
    fontSize: 10,
    textTransform: 'uppercase',
  },
  viewArrow: {
    fontSize: 20,
    fontWeight: '600',
  },
  header: {
    padding: 16,
    paddingTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  backButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  backArrow: {
    fontSize: 18,
    color: '#fff',
    fontWeight: '700',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#fff',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#E0E7FF',
  },
  balanceCard: {
    margin: 16,
    padding: 20,
    borderRadius: 12,
    borderLeftWidth: 5,
    alignItems: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
  },
  balanceLabel: {
    fontSize: 12,
    marginBottom: 6,
  },
  balanceAmount: {
    fontSize: 32,
    fontWeight: 'bold',
    marginBottom: 6,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  balanceStatus: {
    fontSize: 12,
    fontWeight: '600',
  },
  actionToolsContainer: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    gap: 10,
    marginBottom: 16,
  },
  toolBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  filterPillsContainer: {
    marginBottom: 12,
  },
  filterScroll: {
    paddingHorizontal: 16,
    gap: 8,
  },
  filterPill: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  ledgerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  ledgerTitle: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  addButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  addButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 12,
  },
  listContent: {
    paddingHorizontal: 16,
  },
  transactionRow: {
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  transaction: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
    borderLeftWidth: 3,
  },
  transactionInfo: {
    flex: 1,
  },
  transactionDesc: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 2,
  },
  transactionDate: {
    fontSize: 11,
  },
  transactionAmount: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  deleteButtonRed: {
    width: 40,
    height: 40,
    borderRadius: 8,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  deleteButtonRedText: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
  },
  emptyText: {
    fontSize: 14,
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
  modalSubtitle: {
    fontSize: 12,
    marginBottom: 14,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  headerEditBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
  },
  headerEditBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  editButtonSmall: {
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  detailModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  closeModalBtn: {
    padding: 6,
  },
  detailHeroBox: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    marginBottom: 16,
  },
  detailHeroLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  detailHeroAmount: {
    fontSize: 28,
    fontWeight: 'bold',
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e5e7eb',
  },
  detailKey: {
    fontSize: 13,
    fontWeight: '500',
  },
  detailValue: {
    fontSize: 13,
  },
  detailActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
  },
  detailActionBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailActionBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  typeButtons: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 16,
  },
  typeButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
  },
  typeButtonText: {
    fontSize: 13,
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
    marginTop: 12,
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
  detailsModalContent: {
    maxHeight: '90%',
    paddingBottom: 20,
  },
  detailsScrollBody: {
    maxHeight: 460,
  },
  invoiceBannerBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 12,
  },
  invoiceBannerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  invoiceBannerTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  invoiceBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  invoiceBadgeText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
  invoiceBannerDate: {
    fontSize: 12,
    marginTop: 2,
  },
  itemsCard: {
    marginTop: 12,
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  itemsCardHeader: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e5e7eb',
  },
  itemsCardTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  itemTableHeader: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  itemColHeader: {
    fontSize: 11,
    fontWeight: '700',
  },
  itemTableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  itemNameText: {
    fontSize: 13,
    fontWeight: '600',
  },
  itemQtyPriceText: {
    fontSize: 12,
  },
  itemTotalText: {
    fontSize: 13,
    fontWeight: '700',
  },
  breakdownBox: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  breakdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 3,
  },
  breakdownLabel: {
    fontSize: 12,
  },
  breakdownVal: {
    fontSize: 12,
    fontWeight: '600',
  },
  breakdownGrandLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  breakdownGrandVal: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  notesBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  notesTitle: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 2,
  },
  notesText: {
    fontSize: 12,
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
  markPaidBtn: {
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    marginBottom: 10,
    elevation: 2,
  },
  markPaidBtnText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
  },
});
