import {
  collection,
  query,
  where,
  getDocs,
  writeBatch,
  doc,
} from 'firebase/firestore';
import { db } from '../firebaseConfig';

export interface BalanceSyncResult {
  customerUpdates: number;
  vendorUpdates: number;
  totalCustomers: number;
  totalVendors: number;
}

// Track whether an auto-sync has already run in this app session to avoid repeated checks
let hasAutoSynced = false;

/**
 * Calculates true balance sums from historical transactions and updates
 * Customer and Vendor records with pre-aggregated `currentBalance` in batched writes.
 */
export async function syncUserBalances(userId: string): Promise<BalanceSyncResult> {
  if (!userId) {
    return { customerUpdates: 0, vendorUpdates: 0, totalCustomers: 0, totalVendors: 0 };
  }

  // 1. Calculate true Customer balances from transactions collection
  const customerBalances: Record<string, number> = {};
  const txQuery = query(
    collection(db, 'transactions'),
    where('userId', '==', userId)
  );
  const txSnapshot = await getDocs(txQuery);
  txSnapshot.forEach((docSnap) => {
    const data = docSnap.data();
    const cId = data.customerId;
    if (!cId) return;
    if (customerBalances[cId] === undefined) {
      customerBalances[cId] = 0;
    }
    const amt = typeof data.amount === 'number' ? data.amount : parseFloat(data.amount) || 0;
    if (data.type === 'credit') {
      customerBalances[cId] += amt;
    } else if (data.type === 'payment') {
      customerBalances[cId] -= amt;
    }
  });

  // 2. Fetch all Customers and determine required updates
  const customerQuery = query(
    collection(db, 'customers'),
    where('userId', '==', userId)
  );
  const customerSnapshot = await getDocs(customerQuery);
  const customerDocsToUpdate: { id: string; newBalance: number }[] = [];

  customerSnapshot.forEach((docSnap) => {
    const data = docSnap.data();
    const expected = customerBalances[docSnap.id] || 0;
    const current = data.currentBalance;
    if (current === undefined || Math.abs(current - expected) > 0.001) {
      customerDocsToUpdate.push({ id: docSnap.id, newBalance: expected });
    }
  });

  // 3. Calculate true Vendor balances from vendor_transactions collection
  const vendorBalances: Record<string, number> = {};
  const vTxQuery = query(
    collection(db, 'vendor_transactions'),
    where('userId', '==', userId)
  );
  const vTxSnapshot = await getDocs(vTxQuery);
  vTxSnapshot.forEach((docSnap) => {
    const data = docSnap.data();
    const vId = data.vendorId;
    if (!vId) return;
    if (vendorBalances[vId] === undefined) {
      vendorBalances[vId] = 0;
    }
    const amt = typeof data.amount === 'number' ? data.amount : parseFloat(data.amount) || 0;
    if (data.type === 'debit') {
      vendorBalances[vId] += amt;
    } else if (data.type === 'payment') {
      vendorBalances[vId] -= amt;
    }
  });

  // 4. Fetch all Vendors and determine required updates
  const vendorQuery = query(
    collection(db, 'vendors'),
    where('userId', '==', userId)
  );
  const vendorSnapshot = await getDocs(vendorQuery);
  const vendorDocsToUpdate: { id: string; newBalance: number }[] = [];

  vendorSnapshot.forEach((docSnap) => {
    const data = docSnap.data();
    const expected = vendorBalances[docSnap.id] || 0;
    const current = data.currentBalance;
    if (current === undefined || Math.abs(current - expected) > 0.001) {
      vendorDocsToUpdate.push({ id: docSnap.id, newBalance: expected });
    }
  });

  // 5. Commit batch updates for customers (chunked in max 400 docs per batch)
  let batch = writeBatch(db);
  let count = 0;

  for (const item of customerDocsToUpdate) {
    batch.update(doc(db, 'customers', item.id), {
      currentBalance: item.newBalance,
      balanceUpdatedAt: new Date(),
    });
    count++;
    if (count % 400 === 0) {
      await batch.commit();
      batch = writeBatch(db);
    }
  }

  // Commit remaining customer updates
  if (count % 400 !== 0) {
    await batch.commit();
  }

  // 6. Commit batch updates for vendors
  batch = writeBatch(db);
  count = 0;

  for (const item of vendorDocsToUpdate) {
    batch.update(doc(db, 'vendors', item.id), {
      currentBalance: item.newBalance,
      balanceUpdatedAt: new Date(),
    });
    count++;
    if (count % 400 === 0) {
      await batch.commit();
      batch = writeBatch(db);
    }
  }

  if (count % 400 !== 0) {
    await batch.commit();
  }

  hasAutoSynced = true;

  return {
    customerUpdates: customerDocsToUpdate.length,
    vendorUpdates: vendorDocsToUpdate.length,
    totalCustomers: customerSnapshot.size,
    totalVendors: vendorSnapshot.size,
  };
}

/**
 * Checks if any customer or vendor document lacks the pre-aggregated `currentBalance`
 * and runs a background synchronization if needed (only once per session).
 */
export function checkAndAutoSyncBalances(
  userId: string,
  customers: { currentBalance?: number }[],
  vendors?: { currentBalance?: number }[]
) {
  if (hasAutoSynced || !userId) return;

  const hasMissingCustomerBalance = customers.some((c) => c.currentBalance === undefined);
  const hasMissingVendorBalance = vendors ? vendors.some((v) => v.currentBalance === undefined) : false;

  if (hasMissingCustomerBalance || hasMissingVendorBalance) {
    hasAutoSynced = true;
    syncUserBalances(userId).catch((err) => {
      console.warn('Auto balance sync background error:', err);
    });
  }
}
