/**
 * Bill photo / PDF storage.
 *
 * File data (base64, often 250–650 KB) is kept in its own `attachments` collection instead of
 * inside transaction documents. Transactions only carry a small reference
 * ({ type, name, mimeType, size, attachmentId }), so loading lists of transactions stays fast;
 * the file itself is downloaded only when a transaction's details are opened.
 */
import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, type WriteBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { sanitizeBillAttachment, type BillAttachment } from './billAttachment';

export const ATTACHMENTS = 'attachments';

/** Small, Firestore-safe reference stored on the transaction (no file data). */
export function toAttachmentRef(bill: BillAttachment, attachmentId: string): BillAttachment {
  return {
    type: bill.type === 'pdf' ? 'pdf' : 'image',
    name: bill.name || (bill.type === 'pdf' ? 'Bill_Document.pdf' : 'Bill_Photo.jpg'),
    mimeType: bill.mimeType || (bill.type === 'pdf' ? 'application/pdf' : 'image/jpeg'),
    ...(typeof bill.size === 'number' && bill.size > 0 ? { size: bill.size } : {}),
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
 * Adds the attachment chosen for a transaction to the transaction's write batch, so the file and
 * the transaction are saved together (offline too) and returns:
 *   bill        — the reference to store on the transaction (null = no attachment)
 *   replacedId  — a previous file that is no longer used; pass it to `deleteAttachment` after
 *                 starting the batch commit
 *
 *  - nothing chosen          → no attachment; the previous file (if any) is replaced
 *  - unchanged existing file → its reference as-is
 *  - newly picked file       → stored in the batch; the previous file (if any) is replaced
 */
export function stageTransactionAttachment(
  batch: WriteBatch,
  userId: string,
  chosen: BillAttachment | null,
  previous: BillAttachment | null | undefined,
  parent: { collection: string; id?: string }
): { bill: BillAttachment | null; replacedId?: string } {
  const prevId = previous?.attachmentId;

  if (!chosen) return { bill: null, replacedId: prevId };

  // Existing stored file, not replaced
  if (chosen.attachmentId && !chosen.data) {
    return { bill: toAttachmentRef(chosen, chosen.attachmentId) };
  }
  if (chosen.attachmentId && chosen.attachmentId === prevId) {
    return { bill: toAttachmentRef(chosen, chosen.attachmentId) };
  }

  const clean = sanitizeBillAttachment(chosen);
  if (!clean || !clean.data) return { bill: null, replacedId: prevId };

  const ref = doc(collection(db, ATTACHMENTS));
  batch.set(ref, attachmentDocData(clean as BillAttachment & { data: string }, userId, parent));
  dataCache.set(ref.id, clean.data);

  return { bill: toAttachmentRef(clean, ref.id), replacedId: prevId && prevId !== ref.id ? prevId : undefined };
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
