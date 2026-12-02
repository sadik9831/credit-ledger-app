import { useEffect } from 'react';
import { collection, doc, onSnapshot, query, where, writeBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { STOCK_ITEMS, STOCK_MOVES, planStockSync, type StockItem, type StockMove } from './stock';

const BATCH_SIZE = 450; // Firestore limit is 500 writes per batch
const DEBOUNCE_MS = 2000;

/**
 * Background stock sync for the signed-in user: keeps each item's stored stock and average
 * buying cost equal to what its stock lines add up to (several phones, offline entries,
 * deleted lines). Like the ledger sync it only acts on complete, server-confirmed data and only
 * writes figures that differ, so after one pass the next snapshot produces no further writes.
 */
export function useStockSync(userId?: string) {
  useEffect(() => {
    if (!userId) return;
    let items: StockItem[] | null = null;
    let moves: StockMove[] | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let rerun = false;
    let cancelled = false;

    const run = async () => {
      if (!items || !moves || cancelled) return;
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      try {
        const updates = planStockSync(items, moves);
        for (let i = 0; i < updates.length && !cancelled; i += BATCH_SIZE) {
          const batch = writeBatch(db);
          updates.slice(i, i + BATCH_SIZE).forEach((u) => batch.update(doc(db, STOCK_ITEMS, u.id), u.data));
          await batch.commit();
        }
        if (updates.length) console.log(`[stockSync] corrected ${updates.length} items`);
      } catch (error) {
        console.error('[stockSync] failed:', error);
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

    const unsubItems = onSnapshot(
      query(collection(db, STOCK_ITEMS), where('userId', '==', userId)),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        items = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        schedule();
      },
      (error) => console.error('[stockSync] items listener error:', error)
    );

    const unsubMoves = onSnapshot(
      query(collection(db, STOCK_MOVES), where('userId', '==', userId)),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        moves = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        schedule();
      },
      (error) => console.error('[stockSync] stock lines listener error:', error)
    );

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubItems();
      unsubMoves();
    };
  }, [userId]);
}
