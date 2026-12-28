/**
 * Bill photo / PDF storage.
 *
 * File data (base64, often 250–650 KB) is kept in its own `attachments` collection instead of
 * inside transaction documents. Transactions only carry small references
 * ({ type, name, mimeType, size, attachmentId }) — the first file in `billAttachment`, any more
 * in `moreAttachments` — so loading lists of transactions stays fast; a file itself is
 * downloaded only when a transaction's details are opened.
 */
import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, type WriteBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { attachmentDefaults, sanitizeBillAttachment, type BillAttachment } from './billAttachment';

export const ATTACHMENTS = 'attachments';

/** Small, Firestore-safe reference stored on the transaction (no file data). */
export function toAttachmentRef(bill: BillAttachment, attachmentId: string): BillAttachment {
  const kind = attachmentDefaults(bill.type);
  return {
    type: kind.type,
    name: bill.name || kind.name,
    mimeType: bill.mimeType || kind.mimeType,
    ...(typeof bill.size === 'number' && bill.size > 0 ? { size: bill.size } : {}),
    ...(kind.type === 'audio' && typeof bill.durationSec === 'number' && bill.durationSec > 0
      ? { durationSec: bill.durationSec }
      : {}),
    attachmentId,
  };
}

/** Fields of an `attachments` document. */
export function attachmentDocData(
  bill: BillAttachment & { data: string },
  userId: string,
  parent: { collection: string; id?: string }
) {
  return {
    userId,
    type: bill.type,
    name: bill.name,
    mimeType: bill.mimeType,
    size: bill.size ?? Math.round((bill.data.length * 3) / 4),
    data: bill.data,
    parentCollection: parent.collection,
    ...(parent.id ? { parentId: parent.id } : {}),
    createdAt: new Date(),
  };
}

// In-memory cache so reopening the same bill doesn't download it again this session
const dataCache = new Map<string, string>();

/**
 * Most files one entry keeps. They are saved in one batch with the entry, and a batch can carry
 * at most 10 MB: 10 files of at most ~850 KB each stay under it.
 */
export const MAX_BILL_FILES = 10;

/** The bill-file fields of a transaction */
type WithBills =
  | { billAttachment?: BillAttachment | null; moreAttachments?: BillAttachment[] | null; invoicePhoto?: string }
  | null
  | undefined;

/**
 * Every bill file of a transaction, in order. The first is in `billAttachment` (or, on very old
 * entries, the photo itself in `invoicePhoto`); the 2nd onwards are in `moreAttachments`. The
 * first stays in `billAttachment` so older entries, the invoice website and backups read it as
 * before.
 */
export function transactionAttachments(t: WithBills): BillAttachment[] {
  if (!t) return [];
  const first: BillAttachment | null =
    t.billAttachment ||
    (typeof t.invoicePhoto === 'string' && t.invoicePhoto
      ? { type: 'image', name: 'Bill_Photo.jpg', data: t.invoicePhoto, mimeType: 'image/jpeg' }
      : null);
  const more = Array.isArray(t.moreAttachments) ? t.moreAttachments.filter(Boolean) : [];
  return first ? [first, ...more] : more;
}

/** Ids of a transaction's stored files (to delete them with it) */
export const transactionAttachmentIds = (t: WithBills): string[] =>
  transactionAttachments(t)
    .map((bill) => bill.attachmentId)
    .filter((id): id is string => !!id);

/** Badge for an entry's files: "📷 Bill Photo", "📄 Bill PDF", "🎤 Voice note" or "📎 3 files" ('' when none) */
export function attachmentsLabel(bills: BillAttachment[]): string {
  if (bills.length === 0) return '';
  if (bills.length > 1) return `📎 ${bills.length} files`;
  if (bills[0].type === 'audio') return '🎤 Voice note';
  return bills[0].type === 'pdf' ? '📄 Bill PDF' : '📷 Bill Photo';
}

/** Excel / backup column: "No", "Yes" or "Yes (3 files)" */
export function attachmentsSummary(t: WithBills): string {
  const count = transactionAttachments(t).length;
  return count > 1 ? `Yes (${count} files)` : count ? 'Yes' : 'No';
}

/**
 * Adds the files chosen for a transaction to the transaction's write batch, so the files and the
 * transaction are saved together (offline too). Returns:
 *   bills       — the references to store on the transaction, in order: the first goes in
 *                 `billAttachment`, the rest in `moreAttachments`
 *   removedIds  — earlier files that are no longer used; pass each to `deleteAttachment` after
 *                 starting the batch commit
 *
 * A file already stored (it has an attachmentId) keeps its reference; a newly picked one is
 * stored in the batch.
 */
export function stageTransactionAttachments(
  batch: WriteBatch,
  userId: string,
  chosen: BillAttachment[],
  previous: BillAttachment[],
  parent: { collection: string; id?: string }
): { bills: BillAttachment[]; removedIds: string[] } {
  const bills: BillAttachment[] = [];
  chosen.slice(0, MAX_BILL_FILES).forEach((bill) => {
    if (bill.attachmentId) {
      bills.push(toAttachmentRef(bill, bill.attachmentId));
      return;
    }
    const clean = sanitizeBillAttachment(bill);
    if (!clean || !clean.data) return;
    const ref = doc(collection(db, ATTACHMENTS));
    batch.set(ref, attachmentDocData(clean as BillAttachment & { data: string }, userId, parent));
    dataCache.set(ref.id, clean.data);
    bills.push(toAttachmentRef(clean, ref.id));
  });
  const kept = new Set(bills.map((bill) => bill.attachmentId));
  const removedIds = previous
    .map((bill) => bill.attachmentId)
    .filter((id): id is string => !!id && !kept.has(id));
  return { bills, removedIds };
}

/**
 * Deletes a stored file in the background (offline too); never throws and never blocks.
 * Kept out of transaction batches on purpose: deleting a file that is already gone is rejected
 * by the security rules, and that must not stop the transaction itself from saving.
 */
export function deleteAttachment(attachmentId?: string): void {
  if (!attachmentId) return;
  dataCache.delete(attachmentId);
  deleteDoc(doc(db, ATTACHMENTS, attachmentId)).catch((error) =>
    console.warn('Could not delete attachment', attachmentId, error)
  );
}

/** Downloads a stored file's data URL (cached for the session). */
export async function loadAttachmentData(attachmentId: string): Promise<string | null> {
  const cached = dataCache.get(attachmentId);
  if (cached) return cached;
  const snap = await getDoc(doc(db, ATTACHMENTS, attachmentId));
  const data = snap.exists() ? (snap.data().data as string | undefined) : undefined;
  if (data) dataCache.set(attachmentId, data);
  return data ?? null;
}

/**
 * React hook: returns the attachment with its `data` filled in, downloading it on demand
 * when only a reference is available. `loading` is true while downloading.
 */
export function useResolvedAttachment(attachment: BillAttachment | null | undefined) {
  const needsLoad = !!attachment && !attachment.data && !!attachment.attachmentId;
  const attachmentId = needsLoad ? attachment?.attachmentId : undefined;

  const [loaded, setLoaded] = useState<{ id: string; data: string | null } | null>(null);

  useEffect(() => {
    if (!attachmentId) return;
    let cancelled = false;
    loadAttachmentData(attachmentId)
      .then((data) => {
        if (!cancelled) setLoaded({ id: attachmentId, data });
      })
      .catch((error) => {
        console.warn('Could not load attachment', attachmentId, error);
        if (!cancelled) setLoaded({ id: attachmentId, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [attachmentId]);

  if (!attachment) return { attachment: null, loading: false, failed: false };
  if (!needsLoad) return { attachment, loading: false, failed: false };

  const cached = attachmentId ? dataCache.get(attachmentId) : undefined;
  if (cached) return { attachment: { ...attachment, data: cached }, loading: false, failed: false };

  if (loaded && loaded.id === attachmentId) {
    return loaded.data
      ? { attachment: { ...attachment, data: loaded.data }, loading: false, failed: false }
      : { attachment, loading: false, failed: true };
  }
  return { attachment, loading: true, failed: false };
}
