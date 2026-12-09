/**
 * Recycle Bin: whatever is deleted in the app (and GST invoices deleted on the invoice website)
 * is kept here for BIN_DAYS days and can be restored until then; after that it is removed for good.
 *
 *   recycle_bin        — one entry per delete: what it was ("Payment ₹600"), when, how many records
 *   recycle_bin_items  — a copy of every deleted record: { binId, collection, docId, data }
 *
 * Moving to the bin copies each record and deletes it in the same batch, so a record is never lost
 * half way. Restoring writes the records back under their own ids; the background ledger and stock
 * syncs then put balances, payment splits and stock right by themselves. Bill / proof files are not
 * copied: they stay in `attachments` until the bin entry is deleted for good.
 */
import { useEffect } from 'react';
import { collection, doc, getDoc, getDocs, increment, query, where, writeBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { deleteAttachment, transactionAttachmentIds } from './attachments';
import { toMillis } from './contactMatching';
import { formatDate } from './dateFilters';
import { saveInBackground } from './offlineWrites';
import { round3, STOCK_ITEMS, STOCK_MOVES } from './stock';

export const RECYCLE_BIN = 'recycle_bin';
export const RECYCLE_BIN_ITEMS = 'recycle_bin_items';
/** Days a deleted thing stays in the bin */
export const BIN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Each record is two writes (copy + delete); Firestore allows 500 writes per batch */
const RECORDS_PER_BATCH = 200;
const WRITES_PER_BATCH = 450;

export type BinKind =
  | 'customer_entry'
  | 'vendor_entry'
  | 'customer'
  | 'customers'
  | 'vendor'
  | 'quick_payment'
  | 'stock_item'
  | 'stock_items'
  | 'stock_line'
  | 'counter_sale'
  | 'invoice';

/** A record to keep: where it was, its id, and its fields */
export interface BinRecord {
  collection: string;
  id: string;
  data: Record<string, any>;
}

/** A field change made by the delete (a billing name unlinked), made the other way on restore */
export interface BinPatch {
  collection: string;
  id: string;
  data: Record<string, any>;
}

export interface BinEntryInput {
  kind: BinKind;
  /** "Payment ₹600" */
  title: string;
  /** "Ramesh · CTN-0003 · 09/12/2026" */
  detail?: string;
  /** Restored only while this record is there (the customer of an entry, the item of a stock line) */
  needs?: { collection: string; id: string; label: string };
  patches?: BinPatch[];
  /** Bill / proof files of the deleted entries: deleted when the bin entry is deleted for good */
  attachmentIds?: string[];
  /** A GST invoice is not restored while another invoice has its number */
  invoiceNo?: string;
}

export interface BinEntry extends BinEntryInput {
  id: string;
  userId: string;
  deletedAt: any;
  count: number;
}

/** A row read as { id, ...fields } → the record to keep */
export function binRecord(collectionName: string, row: { id: string } & Record<string, any>): BinRecord {
  const { id, ...data } = row;
  return { collection: collectionName, id, data };
}

/** A stock-change write made with a delete (stock back in / out), kept out of the record batches */
export interface BinUpdate {
  collection: string;
  id: string;
  data: Record<string, any>;
}

const withoutEmpty = (o: Record<string, any>) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
  );

/**
 * Moves records to the bin: each is copied and deleted in the same batch. `updates` (e.g. the stock
 * of items going back) follow in their own batch. Writes are not awaited: offline they are kept on
 * the phone and uploaded later. Returns the bin entry id.
 */
export function moveToBin(userId: string, entry: BinEntryInput, records: BinRecord[], updates: BinUpdate[] = []): string {
  const binRef = doc(collection(db, RECYCLE_BIN));
  const commits: Promise<unknown>[] = [];
  for (let i = 0; i === 0 || i < records.length; i += RECORDS_PER_BATCH) {
    const batch = writeBatch(db);
    if (i === 0) {
      batch.set(binRef, { ...withoutEmpty(entry), userId, count: records.length, deletedAt: new Date() });
    }
    records.slice(i, i + RECORDS_PER_BATCH).forEach((record, j) => {
      batch.set(doc(collection(db, RECYCLE_BIN_ITEMS)), {
        userId,
        binId: binRef.id,
        collection: record.collection,
        docId: record.id,
        order: i + j,
        data: record.data,
      });
      batch.delete(doc(db, record.collection, record.id));
    });
    commits.push(batch.commit());
  }
  for (let i = 0; i < updates.length; i += WRITES_PER_BATCH) {
    const batch = writeBatch(db);
    updates.slice(i, i + WRITES_PER_BATCH).forEach((u) => batch.update(doc(db, u.collection, u.id), u.data));
    commits.push(batch.commit());
  }
  saveInBackground(Promise.all(commits), 'deletion');
  return binRef.id;
}

const isPermissionDenied = (error: any) => String(error?.code || error?.message || '').includes('permission-denied');

/** Is this record there? (The security rules refuse reading one that is not: it has no owner.) */
async function recordExists(collectionName: string, id: string): Promise<boolean> {
  try {
    return (await getDoc(doc(db, collectionName, id))).exists();
  } catch (error: any) {
    if (isPermissionDenied(error)) return false;
    throw error;
  }
}

/** A record as it is stored, to move to the bin (null when it is not there) */
export async function readBinRecord(collectionName: string, id: string): Promise<BinRecord | null> {
  try {
    const snap = await getDoc(doc(db, collectionName, id));
    return snap.exists() ? { collection: collectionName, id, data: snap.data() as Record<string, any> } : null;
  } catch (error: any) {
    if (isPermissionDenied(error)) return null;
    throw error;
  }
}

const binItems = (userId: string, binId: string) =>
  getDocs(query(collection(db, RECYCLE_BIN_ITEMS), where('userId', '==', userId), where('binId', '==', binId)));

/** Parents first (customer, vendor, item, invoice), so their entries never show up without them */
const PARENTS = ['customers', 'vendors', STOCK_ITEMS, 'invoices'];

export type RestoreResult = { ok: true } | { ok: false; message: string };

/** Puts a bin entry's records back as they were, and removes it from the bin. */
export async function restoreFromBin(userId: string, entry: BinEntry): Promise<RestoreResult> {
  if (entry.needs && !(await recordExists(entry.needs.collection, entry.needs.id))) {
    return {
      ok: false,
      message: `${entry.needs.label} is not in your list any more. Restore ${entry.needs.label} first (if it is in this bin), then this.`,
    };
  }
  if (entry.invoiceNo) {
    const same = await getDocs(
      query(collection(db, 'invoices'), where('userId', '==', userId), where('invoiceNo', '==', entry.invoiceNo))
    );
    if (!same.empty) {
      return {
        ok: false,
        message: `Another GST invoice now has the number ${entry.invoiceNo}, so this one cannot come back with it.`,
      };
    }
  }

  const snap = await binItems(userId, entry.id);
  const items = snap.docs
    .map((d) => ({ ref: d.ref, ...(d.data() as { collection: string; docId: string; order?: number; data: Record<string, any> }) }))
    .sort(
      (a, b) =>
        Number(!PARENTS.includes(a.collection)) - Number(!PARENTS.includes(b.collection)) || (a.order ?? 0) - (b.order ?? 0)
    );
  if (items.length === 0 && entry.count > 0) {
    return {
      ok: false,
      message: 'The deleted records have not reached the internet yet (the phone that deleted them may be offline). Try again later.',
    };
  }

  // Links undone by the delete are made again, where the other record is still there
  const patches: BinPatch[] = [];
  for (const patch of entry.patches || []) {
    if (await recordExists(patch.collection, patch.id)) patches.push(patch);
  }

  // Stock lines put back: their items' stock changes at once (the stock sync confirms it)
  const itemsComingBack = new Set(items.filter((i) => i.collection === STOCK_ITEMS).map((i) => i.docId));
  const stockChange = new Map<string, number>();
  items
    .filter((i) => i.collection === STOCK_MOVES && i.data?.itemId && !itemsComingBack.has(i.data.itemId))
    .forEach((i) => stockChange.set(i.data.itemId, (stockChange.get(i.data.itemId) || 0) + (Number(i.data.qty) || 0)));
  const stockUpdates: { itemId: string; qty: number }[] = [];
  for (const [itemId, qty] of stockChange) {
    if (round3(qty) !== 0 && (await recordExists(STOCK_ITEMS, itemId))) stockUpdates.push({ itemId, qty: round3(qty) });
  }

  const commits: Promise<unknown>[] = [];
  for (let i = 0; i < items.length; i += RECORDS_PER_BATCH) {
    const batch = writeBatch(db);
    items.slice(i, i + RECORDS_PER_BATCH).forEach((item) => {
      batch.set(doc(db, item.collection, item.docId), item.data);
      batch.delete(item.ref);
    });
    commits.push(batch.commit());
  }
  const last = writeBatch(db);
  patches.forEach((p) => last.update(doc(db, p.collection, p.id), p.data));
  stockUpdates.forEach((u) => last.update(doc(db, STOCK_ITEMS, u.itemId), { stock: increment(u.qty), updatedAt: new Date() }));
  last.delete(doc(db, RECYCLE_BIN, entry.id));
  commits.push(last.commit());
  saveInBackground(Promise.all(commits), 'restore');
  return { ok: true };
}

/** Removes a bin entry for good: its kept records and its bill / proof files. */
export async function deleteFromBinForever(userId: string, entry: BinEntry): Promise<void> {
  const snap = await binItems(userId, entry.id);
  const refs = [...snap.docs.map((d) => d.ref), doc(db, RECYCLE_BIN, entry.id)];
  const commits: Promise<unknown>[] = [];
  for (let i = 0; i < refs.length; i += WRITES_PER_BATCH) {
    const batch = writeBatch(db);
    refs.slice(i, i + WRITES_PER_BATCH).forEach((ref) => batch.delete(ref));
    commits.push(batch.commit());
  }
  saveInBackground(Promise.all(commits), 'deletion');
  (entry.attachmentIds || []).forEach((id) => deleteAttachment(id));
}

/** Whole days left before a bin entry is removed for good (0 = due now) */
export function binDaysLeft(entry: Pick<BinEntry, 'deletedAt'>, now = Date.now()): number {
  const deleted = toMillis(entry.deletedAt) || now;
  return Math.max(0, Math.ceil((deleted + BIN_DAYS * DAY_MS - now) / DAY_MS));
}

/** Removes bin entries older than BIN_DAYS days. */
export async function removeExpiredBinEntries(userId: string): Promise<number> {
  const snap = await getDocs(query(collection(db, RECYCLE_BIN), where('userId', '==', userId)));
  const expired = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }) as BinEntry)
    .filter((entry) => binDaysLeft(entry) === 0);
  for (const entry of expired) await deleteFromBinForever(userId, entry);
  return expired.length;
}

/** Once per app start (after a short wait): bin entries older than BIN_DAYS days are removed. */
export function useBinCleanup(userId?: string) {
  useEffect(() => {
    if (!userId) return;
    const timer = setTimeout(() => {
      removeExpiredBinEntries(userId)
        .then((count) => {
          if (count) console.log(`[recycleBin] removed ${count} entries older than ${BIN_DAYS} days`);
        })
        .catch((error) => console.warn('[recycleBin] clean-up failed:', error));
    }, 15000);
    return () => clearTimeout(timer);
  }, [userId]);
}

/** A quick payment and the ledger entry it made go to the bin together (as one entry). */
export async function moveQuickPaymentToBin(
  userId: string,
  payment: { id: string; transactionId?: string | null; customerId?: string | null; customerName?: string; amount?: number; date?: any }
): Promise<void> {
  const [quick, entry] = await Promise.all([
    readBinRecord('quick_payments', payment.id),
    payment.transactionId ? readBinRecord('transactions', payment.transactionId) : Promise.resolve(null),
  ]);
  const records = [quick, entry].filter((r): r is BinRecord => !!r);
  if (!records.length) return;
  // The entry's own customer (a linked billing name's payments are in the main account)
  const customerId = entry?.data.customerId || payment.customerId;
  moveToBin(
    userId,
    {
      kind: 'quick_payment',
      title: `Quick payment ${binMoney(payment.amount)}`,
      detail: [payment.customerName, formatDate(payment.date)].filter(Boolean).join(' · '),
      needs: customerId ? { collection: 'customers', id: customerId, label: payment.customerName || 'The customer' } : undefined,
      attachmentIds: entry ? transactionAttachmentIds(entry.data) : [],
    },
    records
  );
}

/** "₹1,180" */
export const binMoney = (n: unknown) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`;
const money = binMoney;

/** "Payment ₹600", "Credit ₹1,000", "Invoice INV-0004 ₹2,360", "Purchase ₹5,000" */
export function entryTitle(t: Record<string, any>): string {
  if (t.type === 'payment') return `Payment ${money(t.amount)}`;
  if (t.type === 'debit') return `Purchase ${money(t.amount)}`;
  if (t.invoiceNo && Array.isArray(t.items) && t.items.length) return `Invoice ${t.invoiceNo} ${money(t.amount)}`;
  return `Credit ${money(t.amount)}`;
}

