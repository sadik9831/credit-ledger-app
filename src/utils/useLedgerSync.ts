import { useEffect } from 'react';
import { collection, onSnapshot, query, where, writeBatch, doc } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { planLedgerSync, type LedgerTransaction } from './ledgerSync';

const BATCH_SIZE = 450; // Firestore limit is 500 writes per batch
const DEBOUNCE_MS = 1500;

/**
 * Background ledger sync for the signed-in user.
 * Watches all customer transactions and writes any missing transaction numbers,
 * corrected payment splits and regenerated auto-descriptions.
 *
 * It only acts on server-confirmed data (not partial offline cache) and only writes
 * fields that differ, so after one pass the next snapshot produces no further writes.
 */
export function useLedgerSync(userId?: string) {
  useEffect(() => {
    if (!userId) return;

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
        const updates = planLedgerSync(latest);
        for (let i = 0; i < updates.length && !cancelled; i += BATCH_SIZE) {
          const batch = writeBatch(db);
          updates.slice(i, i + BATCH_SIZE).forEach(u => batch.update(doc(db, 'transactions', u.id), u.data));
          await batch.commit();
        }
        if (updates.length > 0) {
          console.log(`[ledgerSync] updated ${updates.length} transactions`);
        }
      } catch (error) {
        console.error('[ledgerSync] failed:', error);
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

    const q = query(collection(db, 'transactions'), where('userId', '==', userId));
    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      snapshot => {
        // Wait for complete, server-confirmed data so numbering never collides with unseen transactions
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        latest = snapshot.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
        schedule();
      },
      error => console.error('[ledgerSync] listener error:', error)
    );

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [userId]);
}
