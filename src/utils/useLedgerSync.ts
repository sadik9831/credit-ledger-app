import { useEffect } from 'react';
import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  query,
  where,
  writeBatch,
} from '../firebase/firestore';
import { db } from '../firebaseConfig';
import {
  planLedgerSync,
  planPartySummaries,
  findInlineAttachments,
  partyCollection,
  CUSTOMER_LEDGER,
  VENDOR_LEDGER,
  type LedgerKind,
  type LedgerTransaction,
  type LedgerUpdate,
  type PartyDoc,
} from './ledgerSync';
import { ATTACHMENTS, attachmentDocData, toAttachmentRef } from './attachments';

const BATCH_SIZE = 450; // Firestore limit is 500 writes per batch
// Bill files are up to ~650 KB each and a commit is limited to ~10 MB, so move a few per batch
const ATTACHMENT_BATCH_SIZE = 4;
const DEBOUNCE_MS = 1500;

async function commitUpdates(collectionName: string, updates: LedgerUpdate[], isCancelled: () => boolean) {
  for (let i = 0; i < updates.length && !isCancelled(); i += BATCH_SIZE) {
    const batch = writeBatch(db);
    updates.slice(i, i + BATCH_SIZE).forEach(u => batch.update(doc(db, collectionName, u.id), u.data));
    await batch.commit();
  }
}

/**
 * Watches one ledger (customer `transactions` + `customers`, or `vendor_transactions` + `vendors`)
 * for a user and keeps it correct:
 *  1. moves bill photos/PDFs stored inside transactions into the `attachments` collection
 *     (copy + reference swap in ONE atomic batch, so a file is never lost)
 *  2. assigns transaction numbers, payment splits and auto-descriptions
 *  3. stores balance / transaction count / last activity on each customer or vendor
 *
 * It only acts on server-confirmed data (not partial offline cache) and only writes fields that
 * differ, so after one pass the next snapshot produces no further writes.
 * Returns a cleanup function.
 */
function watchLedger(userId: string, kind: LedgerKind): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let rerun = false;
  let txns: LedgerTransaction[] | null = null;
  let parties: PartyDoc[] | null = null;
  let cancelled = false;
  const isCancelled = () => cancelled;
  const label = kind.collection;

  const run = async () => {
    if (!txns || !parties || cancelled) return;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      // 1. Move inline bill files out of transactions (atomic per transaction)
      const inline = findInlineAttachments(txns);
      for (let i = 0; i < inline.length && !cancelled; i += ATTACHMENT_BATCH_SIZE) {
        const batch = writeBatch(db);
        inline.slice(i, i + ATTACHMENT_BATCH_SIZE).forEach(item => {
          const attRef = doc(collection(db, ATTACHMENTS));
          batch.set(attRef, attachmentDocData(item.bill, userId, { collection: kind.collection, id: item.id }));
          batch.update(doc(db, kind.collection, item.id), {
            billAttachment: toAttachmentRef(item.bill, attRef.id),
            invoicePhoto: deleteField(),
          });
        });
        await batch.commit();
      }
      if (inline.length > 0) console.log(`[ledgerSync] ${label}: moved ${inline.length} bill files`);

      // 2. Transaction numbers, payment splits, auto-descriptions
      const txnUpdates = planLedgerSync(txns, kind);
      await commitUpdates(kind.collection, txnUpdates, isCancelled);

      // 3. Balance / count / last activity on each customer or vendor
      const partyUpdates = planPartySummaries(txns, parties, kind);
      await commitUpdates(partyCollection(kind), partyUpdates, isCancelled);

      if (txnUpdates.length || partyUpdates.length) {
        console.log(
          `[ledgerSync] ${label}: updated ${txnUpdates.length} transactions, ${partyUpdates.length} ${partyCollection(kind)}`
        );
      }
    } catch (error) {
      console.error(`[ledgerSync] ${label} failed:`, error);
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

  // Wait for complete, server-confirmed data so numbering never collides with unseen transactions
  const txnQuery = query(collection(db, kind.collection), where('userId', '==', userId));
  const unsubTxns = onSnapshot(
    txnQuery,
    { includeMetadataChanges: true },
    snapshot => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      txns = snapshot.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
      schedule();
    },
    error => console.error(`[ledgerSync] ${label} listener error:`, error)
  );

  const partyQuery = query(collection(db, partyCollection(kind)), where('userId', '==', userId));
  const unsubParties = onSnapshot(
    partyQuery,
    { includeMetadataChanges: true },
    snapshot => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      parties = snapshot.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
      schedule();
    },
    error => console.error(`[ledgerSync] ${partyCollection(kind)} listener error:`, error)
  );

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    unsubTxns();
    unsubParties();
  };
}

/**
 * Background ledger sync for the signed-in user: keeps transaction numbers (TXN-/VTX-),
 * payment splits, auto-descriptions, stored balances and bill storage correct for all
 * customers and vendors.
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
