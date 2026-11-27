import { useEffect } from 'react';
import { collection, onSnapshot, query, where, writeBatch, doc } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import {
  planLedgerSync,
  CUSTOMER_LEDGER,
  VENDOR_LEDGER,
  type LedgerKind,
  type LedgerTransaction,
} from './ledgerSync';

const BATCH_SIZE = 450; // Firestore limit is 500 writes per batch
const DEBOUNCE_MS = 1500;

/**
 * Watches one ledger (customer `transactions` or `vendor_transactions`) for a user and writes
 * missing transaction numbers, corrected payment splits and regenerated auto-descriptions.
 *
 * It only acts on server-confirmed data (not partial offline cache) and only writes fields that
 * differ, so after one pass the next snapshot produces no further writes.
 * Returns a cleanup function.
 */
function watchLedger(userId: string, kind: LedgerKind): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let rerun = false;
  let latest: LedgerTransaction[] | null = null;
  let cancelled = false;

  const run = async () => {
    if (!latest || cancelled) return;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      const updates = planLedgerSync(latest, kind);
      for (let i = 0; i < updates.length && !cancelled; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        updates
          .slice(i, i + BATCH_SIZE)
          .forEach(u => batch.update(doc(db, kind.collection, u.id), u.data));
        await batch.commit();
      }
      if (updates.length > 0) {
        console.log(`[ledgerSync] ${kind.collection}: updated ${updates.length} transactions`);
      }
    } catch (error) {
      console.error(`[ledgerSync] ${kind.collection} failed:`, error);
    } finally {
      running = false;
      if (rerun && !cancelled) {
        rerun = false;
        schedule();
      }
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, DEBOUNCE_MS);
  };

  const q = query(collection(db, kind.collection), where('userId', '==', userId));
  const unsubscribe = onSnapshot(
    q,
    { includeMetadataChanges: true },
    snapshot => {
      // Wait for complete, server-confirmed data so numbering never collides with unseen transactions
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      latest = snapshot.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
      schedule();
    },
    error => console.error(`[ledgerSync] ${kind.collection} listener error:`, error)
  );

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}

/**
 * Background ledger sync for the signed-in user: keeps transaction numbers (TXN-/VTX-),
 * payment splits and auto-descriptions correct for all customers and vendors.
 */
export function useLedgerSync(userId?: string) {
  useEffect(() => {
    if (!userId) return;
    const stopCustomers = watchLedger(userId, CUSTOMER_LEDGER);
    const stopVendors = watchLedger(userId, VENDOR_LEDGER);
    return () => {
      stopCustomers();
      stopVendors();
    };
  }, [userId]);
}
