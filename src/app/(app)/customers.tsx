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
import * as Contacts from 'expo-contacts';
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
} from 'firebase/firestore';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useBusiness } from '../../context/BusinessContext';
import { sendWhatsAppReminder, sendSmsReminder } from '../../utils/reminders';
import { exportCustomerStatementPDF } from '../../utils/pdfExport';
import {
  DATE_FILTER_OPTIONS,
  DateRange,
  isDateInRange,
  formatDate,
  getTransactionTimestamp,
  formatDateToDMY,
  parseDateInput,
  formatDateInputAsTyping,
} from '../../utils/dateFilters';
import {
  allocatePaymentToCredits,
  generatePaymentDescription,
  getCreditRemainingBalances,
  type CreditTransaction
} from '../../utils/partialPayments';
import { toTitleCase, formatTextInputAsTyping } from '../../utils/textFormatting';
import { InvoiceGeneratorModal } from '../../components/InvoiceGeneratorModal';
import { BillAttachment, sanitizeBillAttachment } from '../../utils/billAttachment';
import {
  BillAttachmentPicker,
  BillAttachmentViewer,
} from '../../components/BillAttachmentSection';

interface Customer {
  id: string;
  name: string;
  phone?: string;
  place?: string;
  createdAt?: any;
  isFavorite?: boolean;
  lastTransactionAt?: any;
}

interface TransactionLineItem {
  name: string;
  quantity: number | string;
  price: number | string;
  total?: number;
}

interface Transaction {
  id: string;
  customerId: string;
  type: 'credit' | 'payment';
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
  invoicePhoto?: string;
  billAttachment?: BillAttachment | null;
  // For partial payment tracking
  originalCreditId?: string; // The credit transaction this payment applies to
  remainingBalance?: number; // Remaining amount after this payment
  isFullyPaid?: boolean;
  // For split/partial payments
  appliedToCredits?: {
    creditId: string;
    creditAmount: number;
    amountPaid: number;
    remainingAfter: number;
  }[];
}

export default function CustomersScreen() {
  const { user } = useContext(AuthContext);
  const { colors, isDark } = useTheme();
  const { profile } = useBusiness();

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerBalances, setCustomerBalances] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dateFilter, setDateFilter] = useState<DateRange>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditCustomerModal, setShowEditCustomerModal] = useState(false);
  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [newlyAddedIds, setNewlyAddedIds] = useState<string[]>([]);
  const [viewingTransaction, setViewingTransaction] = useState<Transaction | null>(null);
  const [editingTransactionId, setEditingTransactionId] = useState<string | null>(null);
  const [attachedBill, setAttachedBill] = useState<BillAttachment | null>(null);

  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    place: '',
  });

  // Function to toggle favorite status (optimistic instant update)
  const toggleFavorite = async (customerId: string, currentStatus: boolean) => {
    // Instant optimistic update
    setCustomers(prev =>
      prev.map(c => (c.id === customerId ? { ...c, isFavorite: !currentStatus } : c))
    );
    try {
      await updateDoc(doc(db, 'customers', customerId), {
        isFavorite: !currentStatus,
      });
    } catch (error) {
      console.error('Error toggling favorite:', error);
      // Revert on error
      setCustomers(prev =>
        prev.map(c => (c.id === customerId ? { ...c, isFavorite: currentStatus } : c))
      );
      Alert.alert('Error', 'Failed to update favorite status');
    }
  };

  // Function to import customers from phone contacts
  const importFromContacts = async () => {
    try {
      const { status } = await Contacts.requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Permission Required',
          'Contacts permission is required to import customers. Please grant permission in your device settings.',
          [{ text: 'OK' }]
        );
        return;
      }

      const { data } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers],
      });

      if (data.length > 0) {
        const contactList = data.map(contact => ({
          name: contact.name || 'Unknown',
          phone: contact.phoneNumbers?.[0]?.number || '',
        }));

        // Show contacts selection modal
        Alert.alert(
          'Import Contacts',
          `Found ${contactList.length} contacts. How many would you like to import?`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Import 10', onPress: () => importSelectedContacts(contactList.slice(0, 10)) },
            { text: 'Import 20', onPress: () => importSelectedContacts(contactList.slice(0, 20)) },
            { text: 'Import All', onPress: () => importSelectedContacts(contactList) },
          ]
        );
      } else {
        Alert.alert('No Contacts', 'No contacts found on this device.');
      }
    } catch (error) {
      console.error('Error accessing contacts:', error);
      Alert.alert('Error', 'Failed to access contacts. Please try again.');
    }
  };

  const importSelectedContacts = async (contacts: {name: string, phone: string}[]) => {
    if (!user) return;

    Alert.alert('Importing...', `Importing ${contacts.length} contacts. Please wait.`);

    try {
      let importedCount = 0;
      for (const contact of contacts) {
        // Skip if contact name is empty
        if (!contact.name.trim()) continue;

        // Check if customer already exists by name or phone
        const existingByName = customers.find(c => c.name.toLowerCase().trim() === contact.name.toLowerCase().trim());
        const existingByPhone = contact.phone ? customers.find(c => c.phone === contact.phone) : null;

        if (!existingByName && !existingByPhone) {
          await addDoc(collection(db, 'customers'), {
            userId: user.uid,
            name: contact.name.trim(),
            phone: contact.phone.trim(),
            place: '',
            isFavorite: false,
            createdAt: new Date(),
          });
          importedCount++;
        }
      }

      Alert.alert(
        'Import Complete',
        `Successfully imported ${importedCount} new customers.`,
        [{ text: 'OK' }]
      );
    } catch (error) {
      console.error('Error importing contacts:', error);
      Alert.alert('Error', 'Failed to import some contacts. Please try again.');
    }
  };

  const [editCustomerData, setEditCustomerData] = useState({
    id: '',
    name: '',
    phone: '',
    place: '',
  });

  const [transactionData, setTransactionData] = useState({
    type: 'credit' as 'credit' | 'payment',
    amount: '',
    description: '',
    invoiceNo: '',
    date: formatDateToDMY(),
  });

  // Listen to customers
  useEffect(() => {
    if (!user) return;

    const q = query(
      collection(db, 'customers'),
      where('userId', '==', user.uid)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const customersList: Customer[] = [];
      snapshot.forEach((doc) => {
        customersList.push({ id: doc.id, ...doc.data() } as Customer);
      });
      setCustomers(customersList);
    });

    return unsubscribe;
  }, [user]);

  // Listen to all customer transactions to compute list-level balances
  // Progressive loading: Initially load just the latest transaction per customer
  // Then load full transaction history in background
  useEffect(() => {
    if (!user) return;

    const q = query(
      collection(db, 'transactions'),
      where('userId', '==', user.uid)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const balances: Record<string, number> = {};
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        const cId = d.customerId;
        if (!cId) return;
        if (!balances[cId]) balances[cId] = 0;
        if (d.type === 'credit') balances[cId] += d.amount || 0;
        else if (d.type === 'payment') balances[cId] -= d.amount || 0;
      });
      setCustomerBalances(balances);
    });

    return unsubscribe;
  }, [user]);

  // Listen to selected customer's transactions
  useEffect(() => {
    if (!selectedCustomer || !user) return;

    const q = query(
      collection(db, 'transactions'),
      where('customerId', '==', selectedCustomer.id)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: Transaction[] = [];
      snapshot.forEach((doc) => {
        list.push({ id: doc.id, ...doc.data() } as Transaction);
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
  }, [selectedCustomer, user]);

  const addCustomer = async () => {
    if (!formData.name.trim()) {
      Alert.alert('Required', 'Please enter customer name');
      return;
    }

    try {
      const docRef = await addDoc(collection(db, 'customers'), {
        userId: user?.uid,
        name: toTitleCase(formData.name.trim()),
        phone: formData.phone.trim(),
        place: toTitleCase(formData.place.trim()),
        createdAt: new Date(),
      });

      setNewlyAddedIds((prev) => [docRef.id, ...prev]);
      setFormData({ name: '', phone: '', place: '' });
      setShowAddModal(false);
      Alert.alert('Success', 'Customer added successfully');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      Alert.alert('Error', errorMessage);
    }
  };

  const handleOpenEditCustomer = (customer: Customer) => {
    setEditCustomerData({
      id: customer.id,
      name: customer.name || '',
      phone: customer.phone || '',
      place: customer.place || '',
    });
    setShowEditCustomerModal(true);
  };

  const handleSaveCustomerDetails = async () => {
    if (!editCustomerData.name.trim()) {
      Alert.alert('Required', 'Please enter customer name');
      return;
    }

    try {
      await updateDoc(doc(db, 'customers', editCustomerData.id), {
        name: toTitleCase(editCustomerData.name.trim()),
        phone: editCustomerData.phone.trim(),
        place: toTitleCase(editCustomerData.place.trim()),
      });

      if (selectedCustomer?.id === editCustomerData.id) {
        setSelectedCustomer((prev) =>
          prev
            ? {
                ...prev,
                name: toTitleCase(editCustomerData.name.trim()),
                phone: editCustomerData.phone.trim(),
                place: toTitleCase(editCustomerData.place.trim()),
              }
            : null
        );
      }

      setShowEditCustomerModal(false);
      Alert.alert('Updated', 'Customer details modified successfully');
    } catch (error) {
      console.error('Error updating customer:', error);
      Alert.alert('Error', 'Failed to update customer details');
    }
  };

  const addTransaction = async () => {
    if (!selectedCustomer || !transactionData.amount.trim()) {
      Alert.alert('Required', 'Please enter transaction amount');
      return;
    }

    const amt = parseFloat(transactionData.amount);
    if (isNaN(amt) || amt <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid positive amount');
      return;
    }

    try {
      const now = new Date();
      let txDate = now;

      // Parse date using smart date parser
      const parsedDate = parseDateInput(transactionData.date);
      if (parsedDate) {
        txDate = parsedDate;
      }

      const sanitizedBill = sanitizeBillAttachment(attachedBill);

      // For payment transactions, calculate smart allocation
      let paymentBreakdown = null;
      let enhancedDescription = transactionData.description.trim() ||
        (transactionData.type === 'credit' ? 'Credit Purchase' : 'Payment Received');

      if (transactionData.type === 'payment' && !editingTransactionId) {
        // Get outstanding credits for this customer
        const outstandingCredits: CreditTransaction[] = transactions
          .filter(t => t.type === 'credit')
          .map(t => ({
            id: t.id,
            amount: t.amount,
            description: t.description,
            date: t.date,
            invoiceNo: t.invoiceNo,
          }));

        if (outstandingCredits.length > 0) {
          paymentBreakdown = allocatePaymentToCredits(amt, outstandingCredits);
          enhancedDescription = generatePaymentDescription(paymentBreakdown, amt);
        }
      }

      const payload: any = {
        type: transactionData.type,
        amount: amt,
        description: enhancedDescription,
        ...(transactionData.invoiceNo.trim() ? { invoiceNo: transactionData.invoiceNo.trim() } : {}),
        billAttachment: sanitizedBill || null,
        date: txDate,
        ...(paymentBreakdown ? { appliedToCredits: paymentBreakdown.appliedToCredits } : {}),
      };

      if (editingTransactionId) {
        await updateDoc(doc(db, 'transactions', editingTransactionId), {
          ...payload,
          updatedAt: now,
        });
        Alert.alert('Updated', 'Transaction updated successfully');
        setEditingTransactionId(null);
      } else {
        await addDoc(collection(db, 'transactions'), {
          customerId: selectedCustomer.id,
          userId: user?.uid,
          createdAt: now,
          ...payload,
        });

        // Show informative alert for payments with breakdown
        if (transactionData.type === 'payment' && paymentBreakdown && paymentBreakdown.appliedToCredits.length > 0) {
          const msg = paymentBreakdown.overpaymentAmount > 0
            ? `Payment recorded! Applied ₹${paymentBreakdown.totalApplied.toLocaleString('en-IN')} to ${paymentBreakdown.appliedToCredits.length} credit(s), ₹${paymentBreakdown.overpaymentAmount.toLocaleString('en-IN')} recorded as advance.`
            : `Payment recorded! Applied to ${paymentBreakdown.appliedToCredits.length} credit transaction(s).`;
          Alert.alert('Success', msg);
        } else {
          Alert.alert('Success', 'Transaction recorded with bill proof');
        }
      }

      setTransactionData({ type: 'credit', amount: '', description: '', invoiceNo: '', date: formatDateToDMY() });
      setAttachedBill(null);
      setShowTransactionModal(false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      Alert.alert('Error', errorMessage);
    }
  };

  const handleMarkCreditAsPaid = (creditTx: Transaction) => {
    const creditRemainingMap = getCreditRemainingBalances(transactions);
    const remainingBal = creditRemainingMap[creditTx.id] !== undefined ? creditRemainingMap[creditTx.id] : creditTx.amount;

    if (remainingBal <= 0) {
      Alert.alert('Already Paid', 'This credit transaction is already fully paid.');
      return;
    }

    const memo = creditTx.invoiceNo
      ? `Payment for Invoice ${creditTx.invoiceNo}`
      : `Payment for ${creditTx.description || 'Credit purchase'} (₹${remainingBal.toLocaleString('en-IN')})`;

    const doCreatePayment = async () => {
      try {
        const now = new Date();
        await addDoc(collection(db, 'transactions'), {
          customerId: selectedCustomer?.id || creditTx.customerId,
          userId: user?.uid,
          type: 'payment',
          amount: remainingBal,
          description: memo,
          invoiceNo: creditTx.invoiceNo || '',
          date: now,
          createdAt: now,
          appliedToCredits: [
            {
              creditId: creditTx.id,
              creditAmount: creditTx.amount,
              amountPaid: remainingBal,
              remainingAfter: 0,
              invoiceNo: creditTx.invoiceNo,
            }
          ],
        });
        setViewingTransaction(null);
        Alert.alert(
          'Payment Recorded! 🎉',
          `Payment of ₹${remainingBal.toLocaleString('en-IN')} has been recorded and deducted from customer balance.`
        );
      } catch (err: any) {
        Alert.alert('Error', err.message || 'Could not record payment');
      }
    };

    Alert.alert(
      'Record Payment (Mark as Paid)',
      `Record a payment of ₹${remainingBal.toLocaleString('en-IN')} to clear the remaining balance of this transaction?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Create Payment', style: 'default', onPress: doCreatePayment },
      ]
    );
  };

  const deleteTransaction = (transactionId: string) => {
    const doDelete = async () => {
      try {
        await deleteDoc(doc(db, 'transactions', transactionId));
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'An error occurred';
        Alert.alert('Error', errorMessage);
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm('Are you sure you want to delete this transaction?')) {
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
      date: formatDateToDMY(transaction.date),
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

  const deleteCustomer = (customerId: string, customerName: string) => {
    const doDelete = async () => {
      try {
        await deleteDoc(doc(db, 'customers', customerId));
        const transQuery = query(
          collection(db, 'transactions'),
          where('customerId', '==', customerId)
        );
        const transSnapshot = await getDocs(transQuery);
        transSnapshot.forEach(async (docSnap) => {
          await deleteDoc(docSnap.ref);
        });

        if (selectedCustomer?.id === customerId) {
          setSelectedCustomer(null);
        }
        Alert.alert('Deleted', `${customerName} and their records were removed.`);
      } catch (error) {
        console.error('Error deleting customer:', error);
        Alert.alert('Error', 'Error deleting customer');
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`Delete ${customerName} and all associated ledger records? This cannot be undone.`)) {
        doDelete();
      }
    } else {
      Alert.alert(
        'Delete Customer',
        `Delete ${customerName} and all associated records? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: doDelete },
        ]
      );
    }
  };

  // Filter customer list by search (by name, phone, or place/village)
  const filteredCustomers = customers.filter(
    (c) =>
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (c.phone && c.phone.includes(searchQuery)) ||
      (c.place && c.place.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  // Sort customers: Newly added first, then Favorites, then alphabetically
  const sortedCustomers = [...filteredCustomers].sort((a, b) => {
    // Priority 1: Newly added customers (in newlyAddedIds and 0 transactions) come first
    const aIsNew = newlyAddedIds.includes(a.id) && (customerBalances[a.id] === undefined || customerBalances[a.id] === 0) ? 1 : 0;
    const bIsNew = newlyAddedIds.includes(b.id) && (customerBalances[b.id] === undefined || customerBalances[b.id] === 0) ? 1 : 0;
    if (aIsNew !== bIsNew) return bIsNew - aIsNew;

    // Priority 2: Favorites at the top
    const aFav = a.isFavorite ? 1 : 0;
    const bFav = b.isFavorite ? 1 : 0;
    if (aFav !== bFav) return bFav - aFav;

    // Priority 3: Alphabetical order by name
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });

  // Filter transactions by selected date range
  const filteredTransactions = transactions.filter((t) =>
    isDateInRange(t.date, dateFilter, customStart, customEnd)
  );

  const calculateCustomerBalance = (items: Transaction[]) => {
    let balance = 0;
    items.forEach((t) => {
      if (t.type === 'credit') balance += t.amount;
      else balance -= t.amount;
    });
    return balance;
  };

  // If a customer is selected, show their full ledger details
  if (selectedCustomer) {
    const totalBalance = calculateCustomerBalance(transactions);
    const filteredBalance = calculateCustomerBalance(filteredTransactions);

    const handleWhatsApp = async () => {
      if (!selectedCustomer.phone) {
        Alert.alert('No Phone', 'Please add a phone number to send WhatsApp reminders.');
        return;
      }
      await sendWhatsAppReminder({
        customerName: selectedCustomer.name,
        place: selectedCustomer.place,
        phone: selectedCustomer.phone,
        balance: totalBalance,
        businessName: profile.businessName,
        upiId: profile.upiId,
        transactions: transactions,
      });
    };

    const handleSMS = async () => {
      if (!selectedCustomer.phone) {
        Alert.alert('No Phone', 'Please add a phone number to send SMS reminders.');
        return;
      }
      await sendSmsReminder({
        customerName: selectedCustomer.name,
        place: selectedCustomer.place,
        phone: selectedCustomer.phone,
        balance: totalBalance,
        businessName: profile.businessName,
        upiId: profile.upiId,
        transactions: transactions,
      });
    };

    const handleExportPDF = async () => {
      await exportCustomerStatementPDF(
        selectedCustomer,
        filteredTransactions,
        totalBalance,
        profile
      );
    };

    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        {/* Customer Detail Top Bar */}
        <View style={[styles.header, { backgroundColor: colors.primary }]}>
          <TouchableOpacity onPress={() => setSelectedCustomer(null)} style={styles.backButton}>
            <Text style={styles.backArrow}>‹ Back</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>{selectedCustomer.name}</Text>
            <View style={styles.headerSubtitleRow}>
              {selectedCustomer.place ? (
                <Text style={styles.headerSubtitle}>📍 {selectedCustomer.place} &bull; </Text>
              ) : null}
              <Text style={styles.headerSubtitle}>
                {selectedCustomer.phone ? `📞 ${selectedCustomer.phone}` : 'No phone specified'}
              </Text>
            </View>
          </View>
          <TouchableOpacity
            style={[
              styles.headerEditBtn,
              { backgroundColor: selectedCustomer.isFavorite ? '#FBBF24' : 'rgba(255,255,255,0.2)', marginRight: 6 }
            ]}
            onPress={() => toggleFavorite(selectedCustomer.id, selectedCustomer.isFavorite || false)}
          >
            <Text style={styles.headerEditBtnText}>{selectedCustomer.isFavorite ? '⭐' : '☆'}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerEditBtn}
            onPress={() => handleOpenEditCustomer(selectedCustomer)}
          >
            <Text style={styles.headerEditBtnText}>✏️ Edit</Text>
          </TouchableOpacity>
        </View>

        <ScrollView showsVerticalScrollIndicator={false}>
          {/* Outstanding Balance Card */}
          <View
            style={[
              styles.balanceCard,
              {
                backgroundColor: colors.card,
                borderLeftColor:
                  totalBalance > 0
                    ? colors.secondary
                    : totalBalance < 0
                    ? colors.danger
                    : colors.border,
              },
            ]}
          >
            <Text style={[styles.balanceLabel, { color: colors.textSecondary }]}>
              Current Outstanding Balance
            </Text>
            <Text
              style={[
                styles.balanceAmount,
                {
                  color:
                    totalBalance > 0
                      ? (isDark ? '#FBBF24' : '#D97706')
                      : totalBalance < 0
                      ? (isDark ? '#34D399' : '#15803D')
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
                      ? (isDark ? '#451A03' : '#FEF9C3')
                      : totalBalance < 0
                      ? (isDark ? '#064E3B' : '#DCFCE7')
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
                        ? (isDark ? '#FDE047' : '#92400E')
                        : totalBalance < 0
                        ? (isDark ? '#86EFAC' : '#166534')
                        : colors.textSecondary,
                    fontWeight: '700',
                  },
                ]}
              >
                {totalBalance > 0
                  ? '⏳ Customer Credit (Udhar)'
                  : totalBalance < 0
                  ? '✔ Advance Payment'
                  : '✔ Balance Settled'}
              </Text>
            </View>
            {dateFilter !== 'all' && (
              <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 6 }}>
                Selected Period Change: ₹ {filteredBalance.toLocaleString('en-IN')}
              </Text>
            )}
          </View>

          {/* Action Tools: Reminders, Invoices, PDF */}
          <View style={styles.actionToolsContainer}>
            {totalBalance > 0 && (
              <>
                <TouchableOpacity
                  style={[styles.toolBtn, { backgroundColor: '#25D366' }]}
                  onPress={handleWhatsApp}
                >
                  <Text style={styles.toolBtnText}>💬 WhatsApp</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.toolBtn, { backgroundColor: '#3B82F6' }]}
                  onPress={handleSMS}
                >
                  <Text style={styles.toolBtnText}>📱 SMS</Text>
                </TouchableOpacity>
              </>
            )}

            <TouchableOpacity
              style={[styles.toolBtn, { backgroundColor: colors.primary }]}
              onPress={handleExportPDF}
            >
              <Text style={styles.toolBtnText}>📄 PDF Statement</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.toolBtn, { backgroundColor: colors.accent }]}
              onPress={() => setShowInvoiceModal(true)}
            >
              <Text style={styles.toolBtnText}>🧾 New Invoice</Text>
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
                        backgroundColor: isActive ? colors.primary : colors.card,
                        borderColor: isActive ? colors.primary : colors.border,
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

          {/* Custom Period Picker Section (Visible when 'custom' is selected) */}
          {dateFilter === 'custom' && (
            <View style={[styles.customPeriodCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.customPeriodHeader}>
                <Text style={[styles.customPeriodTitle, { color: colors.text }]}>
                  📅 Custom Audit Period
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setCustomStart('');
                    setCustomEnd('');
                  }}
                >
                  <Text style={[styles.customPeriodPreset, { color: colors.primary }]}>
                    Reset Dates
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
                    placeholder="YYYY-MM-DD"
                    value={customStart}
                    onChangeText={setCustomStart}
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
                    placeholder="YYYY-MM-DD"
                    value={customEnd}
                    onChangeText={setCustomEnd}
                    placeholderTextColor="#999"
                  />
                </View>
              </View>
            </View>
          )}

          {/* Ledger Section Header */}
          <View style={styles.ledgerHeader}>
            <View>
              <Text style={[styles.ledgerTitle, { color: colors.text }]}>Transaction History</Text>
              <Text style={{ fontSize: 12, color: colors.textSecondary }}>
                Showing {filteredTransactions.length} of {transactions.length} entries
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.addButton, { backgroundColor: colors.secondary }]}
              onPress={() => {
                setEditingTransactionId(null);
                setAttachedBill(null);
                setTransactionData({ type: 'credit', amount: '', description: '', invoiceNo: '', date: formatDateToDMY() });
                setShowTransactionModal(true);
              }}
            >
              <Text style={styles.addButtonText}>+ Add Transaction</Text>
            </TouchableOpacity>
          </View>

          {/* Transactions List */}
          <View style={styles.listContent}>
            {filteredTransactions.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {transactions.length === 0
                    ? 'No transactions recorded yet.'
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
                          item.type === 'credit'
                            ? (isDark ? '#F59E0B' : '#EAB308')
                            : (isDark ? '#10B981' : '#059669'),
                        borderLeftWidth: 5,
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
                        <Text
                          style={{
                            fontWeight: '700',
                            color:
                              item.type === 'credit'
                                ? (isDark ? '#FBBF24' : '#B45309')
                                : (isDark ? '#34D399' : '#15803D'),
                          }}
                        >
                          {item.type === 'credit' ? '⏳ Credit Purchase (Udhar)' : '✔ Payment Received'}
                        </Text>
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.transactionAmount,
                        {
                          color:
                            item.type === 'credit'
                              ? (isDark ? '#FBBF24' : '#B45309')
                              : (isDark ? '#34D399' : '#15803D'),
                        },
                      ]}
                    >
                      {item.type === 'credit' ? '+' : '-'} ₹ {item.amount.toLocaleString('en-IN')}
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

        {/* Transaction Details Modal - shows details first, with option to edit */}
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
                            viewingTransaction.type === 'credit'
                              ? (isDark ? '#451A03' : '#FEF9C3')
                              : (isDark ? '#064E3B' : '#DCFCE7'),
                          borderColor:
                            viewingTransaction.type === 'credit'
                              ? (isDark ? '#D97706' : '#F59E0B')
                              : (isDark ? '#059669' : '#10B981'),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.detailHeroLabel,
                          {
                            color:
                              viewingTransaction.type === 'credit'
                                ? (isDark ? '#FDE047' : '#92400E')
                                : (isDark ? '#86EFAC' : '#166534'),
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {viewingTransaction.type === 'credit' ? '⏳ CUSTOMER CREDIT (UDHAR)' : '✔ PAYMENT RECEIVED'}
                      </Text>
                      <Text
                        style={[
                          styles.detailHeroAmount,
                          {
                            color:
                              viewingTransaction.type === 'credit'
                                ? (isDark ? '#FBBF24' : '#B45309')
                                : (isDark ? '#34D399' : '#15803D'),
                          },
                        ]}
                      >
                        {viewingTransaction.type === 'credit' ? '+' : '-'} ₹ {viewingTransaction.amount.toLocaleString('en-IN')}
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
                            🧾 OFFICIAL INVOICE
                          </Text>
                          <View style={[styles.invoiceBadge, { backgroundColor: colors.primary }]}>
                            <Text style={styles.invoiceBadgeText}>{viewingTransaction.invoiceNo}</Text>
                          </View>
                        </View>
                        {viewingTransaction.invoiceDate ? (
                          <Text style={[styles.invoiceBannerDate, { color: colors.textSecondary }]}>
                            📅 Invoice Date: <Text style={{ fontWeight: '600', color: colors.text }}>{viewingTransaction.invoiceDate}</Text>
                          </Text>
                        ) : null}
                      </View>
                    ) : null}

                    {/* Key-Value Details */}
                    <View style={styles.detailRow}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Customer:</Text>
                      <Text style={[styles.detailValue, { color: colors.text, fontWeight: '700' }]}>
                        {selectedCustomer.name} {selectedCustomer.place ? `(📍 ${selectedCustomer.place})` : ''}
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
                            color: viewingTransaction.type === 'credit'
                              ? (isDark ? '#FBBF24' : '#B45309')
                              : (isDark ? '#34D399' : '#15803D'),
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {viewingTransaction.type === 'credit' ? '⏳ Credit (Customer owes this)' : '✔ Payment (Customer paid)'}
                      </Text>
                    </View>

                    <View style={[styles.detailRow, { alignItems: 'flex-start' }]}>
                      <Text style={[styles.detailKey, { color: colors.textSecondary }]}>Description:</Text>
                      <Text style={[styles.detailValue, { color: colors.text, flex: 1, textAlign: 'right' }]}>
                        {viewingTransaction.description || 'No description recorded'}
                      </Text>
                    </View>

                    {/* Product / Line Items Breakdown Table */}
                    {viewingTransaction.items && viewingTransaction.items.length > 0 ? (
                      <View style={[styles.itemsCard, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border }]}>
                        <View style={styles.itemsCardHeader}>
                          <Text style={[styles.itemsCardTitle, { color: colors.text }]}>
                            📦 Product Details ({viewingTransaction.items.length} {viewingTransaction.items.length === 1 ? 'item' : 'items'})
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
                            <Text style={[styles.breakdownGrandVal, { color: colors.secondary }]}>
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

                  {/* Mark as Paid Quick Action for Credit Invoices/Udhar */}
                  {viewingTransaction.type === 'credit' && (() => {
                    const creditRemainingMap = getCreditRemainingBalances(transactions);
                    const remainingBal = creditRemainingMap[viewingTransaction.id] !== undefined ? creditRemainingMap[viewingTransaction.id] : viewingTransaction.amount;
                    return (
                      <TouchableOpacity
                        style={[
                          styles.markPaidBtn,
                          { backgroundColor: remainingBal > 0 ? (isDark ? '#065F46' : '#10B981') : colors.border },
                        ]}
                        onPress={() => handleMarkCreditAsPaid(viewingTransaction)}
                        activeOpacity={0.8}
                        disabled={remainingBal <= 0}
                      >
                        <Text style={styles.markPaidBtnText}>
                          {remainingBal > 0
                            ? `💰 Record Payment (Mark as Paid - ₹${remainingBal.toLocaleString('en-IN')})`
                            : '✔ Fully Paid'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })()}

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

        {/* Edit Customer Details Modal */}
        <Modal visible={showEditCustomerModal} transparent animationType="slide">
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
          >
            <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
              <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <Text style={[styles.modalTitle, { color: colors.text }]}>Edit Customer Details</Text>
                <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
                  Modify name, village/place, or phone number.
                </Text>

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Customer / Business Name *</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Customer Name *"
                  value={editCustomerData.name}
                  onChangeText={(text) => setEditCustomerData({ ...editCustomerData, name: formatTextInputAsTyping(text) })}
                  placeholderTextColor="#999"
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Place / Village Name</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="e.g. Rampur, Main Market, Sector 4"
                  value={editCustomerData.place}
                  onChangeText={(text) => setEditCustomerData({ ...editCustomerData, place: formatTextInputAsTyping(text) })}
                  placeholderTextColor="#999"
                />

                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone Number</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Phone Number (e.g. 9876543210)"
                  value={editCustomerData.phone}
                  onChangeText={(text) => setEditCustomerData({ ...editCustomerData, phone: text })}
                  keyboardType="phone-pad"
                  placeholderTextColor="#999"
                />

                <View style={styles.buttonGroup}>
                  <TouchableOpacity
                    style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                    onPress={() => setShowEditCustomerModal(false)}
                  >
                    <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.submitButton, { backgroundColor: colors.primary }]}
                    onPress={handleSaveCustomerDetails}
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
                  {editingTransactionId ? 'Edit Transaction' : 'Record Transaction'}
                </Text>

                {/* Type Switcher */}
                <View style={styles.typeButtons}>
                  <TouchableOpacity
                    style={[
                      styles.typeButton,
                      { borderColor: colors.border },
                      transactionData.type === 'credit' && {
                        backgroundColor: '#EAB308',
                        borderColor: '#CA8A04',
                      },
                    ]}
                    onPress={() => setTransactionData({ ...transactionData, type: 'credit' })}
                  >
                    <Text
                      style={[
                        styles.typeButtonText,
                        { color: colors.text },
                        transactionData.type === 'credit' && { color: '#78350F', fontWeight: 'bold' },
                      ]}
                    >
                      ⏳ Purchase / Credit (Udhar)
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.typeButton,
                      { borderColor: colors.border },
                      transactionData.type === 'payment' && {
                        backgroundColor: '#10B981',
                        borderColor: '#059669',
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
                      ✔ Payment Received
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Requirement 9: Editable Transaction Date */}
                <View style={{ marginBottom: 12 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Transaction Date (DD/MM/YYYY)</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                    ]}
                    placeholder="DD/MM/YYYY (e.g. 23/11/2026)"
                    value={transactionData.date}
                    onChangeText={(text) => {
                      // Smart format as user types: 23112026 → 23/11/2026
                      const formatted = formatDateInputAsTyping(text);
                      setTransactionData({ ...transactionData, date: formatted });
                    }}
                    placeholderTextColor="#999"
                    keyboardType="number-pad"
                    maxLength={10}
                  />
                  <Text style={{ fontSize: 10, color: colors.textSecondary, marginTop: 2 }}>
                    Quick entry: Type 23112026 for 23/11/2026
                  </Text>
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

                <TextInput
                  style={[
                    styles.input,
                    styles.textArea,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Description (e.g. Rice 10kg, Bill #104, UPI Payment)"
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
                  placeholder="Invoice / Bill No (optional, e.g. E-INV/2026-27/001)"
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
                      setTransactionData({ type: 'credit', amount: '', description: '', invoiceNo: '', date: formatDateToDMY() });
                    }}
                  >
                    <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.submitButton, { backgroundColor: colors.primary }]}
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

        {/* Invoice Generator Modal for this customer */}
        <InvoiceGeneratorModal
          visible={showInvoiceModal}
          onClose={() => setShowInvoiceModal(false)}
          initialCustomer={selectedCustomer}
          customers={customers}
          userId={user?.uid}
        />
      </View>
    );
  }

  // Customers Directory Screen
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Customer Directory</Text>
            <Text style={{ fontSize: 12, color: colors.textSecondary }}>
              {customers.length} total customers
            </Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              style={[styles.addButton, { backgroundColor: colors.accent }]}
              onPress={importFromContacts}
            >
              <Text style={styles.addButtonText}>📱 Contacts</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.addButton, { backgroundColor: colors.secondary }]}
              onPress={() => setShowAddModal(true)}
            >
              <Text style={styles.addButtonText}>+ Add Customer</Text>
            </TouchableOpacity>
          </View>
        </View>

        <TextInput
          style={[
            styles.searchInput,
            { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
          ]}
          placeholder="🔍 Search customer by name, village/place, or phone..."
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholderTextColor="#999"
        />

        <FlatList
          data={sortedCustomers}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => {
            const bal = customerBalances[item.id] || 0;
            return (
              <View style={styles.customerRow}>
                <TouchableOpacity
                  style={[
                    styles.customerCard,
                    { backgroundColor: colors.card, borderColor: colors.border, flex: 1 },
                  ]}
                  onPress={() => setSelectedCustomer(item)}
                  activeOpacity={0.7}
                >
                  <View style={styles.customerHeader}>
                    <View style={styles.customerNameContainer}>
                      <Text style={[styles.customerName, { color: colors.text }]}>{item.name}</Text>
                      {item.place ? (
                        <View style={[styles.placePill, { backgroundColor: colors.surfaceSecondary }]}>
                          <Text style={[styles.placePillText, { color: colors.textSecondary }]}>
                            📍 {item.place}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={[styles.customerPhone, { color: colors.textSecondary }]}>
                      {item.phone || 'No phone'}
                    </Text>
                  </View>

                  <View style={styles.customerBalanceBox}>
                    <Text
                      style={[
                        styles.customerBalanceText,
                        {
                          color:
                            bal > 0
                              ? (isDark ? '#FBBF24' : '#D97706')
                              : bal < 0
                              ? (isDark ? '#34D399' : '#15803D')
                              : colors.textSecondary,
                        },
                      ]}
                    >
                      {bal !== 0 ? `₹${Math.abs(bal).toLocaleString('en-IN')}` : 'Settled'}
                    </Text>
                    <Text
                      style={[
                        styles.customerBalanceLabel,
                        {
                          color:
                            bal > 0
                              ? (isDark ? '#FBBF24' : '#D97706')
                              : bal < 0
                              ? (isDark ? '#34D399' : '#15803D')
                              : colors.textSecondary,
                          fontWeight: '600',
                        },
                      ]}
                    >
                      {bal > 0 ? 'Credit (Udhar)' : bal < 0 ? 'Advance' : ''}
                    </Text>
                  </View>

                  <Text style={[styles.viewArrow, { color: colors.primary }]}>›</Text>
                </TouchableOpacity>

                {/* Edit Customer Button */}
                <TouchableOpacity
                  style={[
                    styles.editButtonSmall,
                    {
                      backgroundColor: colors.surfaceSecondary,
                      borderColor: colors.border,
                    },
                  ]}
                  onPress={() => handleOpenEditCustomer(item)}
                  activeOpacity={0.6}
                >
                  <Text style={{ fontSize: 13 }}>✏️</Text>
                </TouchableOpacity>

                {/* Delete Customer Button */}
                <TouchableOpacity
                  style={[
                    styles.deleteButtonRed,
                    {
                      backgroundColor: colors.dangerBg,
                      borderColor: colors.dangerBorder,
                    },
                  ]}
                  onPress={() => deleteCustomer(item.id, item.name)}
                >
                  <Text style={[styles.deleteButtonRedText, { color: colors.danger }]}>✕</Text>
                </TouchableOpacity>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                {searchQuery ? 'No matching customers found' : 'No customers yet. Tap "+ Add Customer" above!'}
              </Text>
            </View>
          }
          contentContainerStyle={{ paddingBottom: 20 }}
        />
      </View>

      {/* Add Customer Modal */}
      <Modal visible={showAddModal} transparent animationType="slide">
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
        >
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: colors.text }]}>Add New Customer</Text>

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Customer / Business Name *"
                value={formData.name}
                onChangeText={(text) => setFormData({ ...formData, name: formatTextInputAsTyping(text) })}
                placeholderTextColor="#999"
              />

              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
                placeholder="Place / Village Name (e.g. Rampur, Main Market)"
                value={formData.place}
                onChangeText={(text) => setFormData({ ...formData, place: formatTextInputAsTyping(text) })}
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
                  style={[styles.submitButton, { backgroundColor: colors.primary }]}
                  onPress={addCustomer}
                >
                  <Text style={styles.submitButtonText}>Save Customer</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Edit Customer Modal in Directory view */}
      <Modal visible={showEditCustomerModal} transparent animationType="slide">
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
          <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Edit Customer Details</Text>
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              Modify name, village/place, or phone number.
            </Text>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Customer / Business Name *</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="Customer Name *"
              value={editCustomerData.name}
              onChangeText={(text) => setEditCustomerData({ ...editCustomerData, name: formatTextInputAsTyping(text) })}
              placeholderTextColor="#999"
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Place / Village Name</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="e.g. Rampur, Main Market, Sector 4"
              value={editCustomerData.place}
              onChangeText={(text) => setEditCustomerData({ ...editCustomerData, place: formatTextInputAsTyping(text) })}
              placeholderTextColor="#999"
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone Number</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
              placeholder="Phone Number (e.g. 9876543210)"
              value={editCustomerData.phone}
              onChangeText={(text) => setEditCustomerData({ ...editCustomerData, phone: text })}
              keyboardType="phone-pad"
              placeholderTextColor="#999"
            />

            <View style={styles.buttonGroup}>
              <TouchableOpacity
                style={[styles.cancelButton, { backgroundColor: colors.surfaceSecondary }]}
                onPress={() => setShowEditCustomerModal(false)}
              >
                <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.submitButton, { backgroundColor: colors.primary }]}
                onPress={handleSaveCustomerDetails}
              >
                <Text style={styles.submitButtonText}>Update Details</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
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
  customerRow: {
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  favoriteButton: {
    width: 40,
    height: 40,
    borderRadius: 8,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  customerCard: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
  },
  customerHeader: {
    flex: 1,
  },
  customerName: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  customerPhone: {
    fontSize: 12,
  },
  customerBalanceBox: {
    alignItems: 'flex-end',
    marginRight: 10,
  },
  customerBalanceText: {
    fontSize: 14,
    fontWeight: '700',
  },
  customerBalanceLabel: {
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
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    gap: 8,
    marginBottom: 16,
  },
  toolBtn: {
    flexGrow: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolBtnText: {
    color: '#fff',
    fontSize: 12,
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
  headerSubtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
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
  customerNameContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 2,
  },
  placePill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  placePillText: {
    fontSize: 11,
    fontWeight: '600',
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
  customPeriodCard: {
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  customPeriodHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  customPeriodTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  customPeriodPreset: {
    fontSize: 12,
    fontWeight: '700',
  },
  customDateInputsRow: {
    flexDirection: 'row',
    gap: 10,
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
    paddingVertical: 7,
    borderRadius: 6,
    fontSize: 13,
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
