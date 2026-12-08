/**
 * GST bills of a month: the copies saved with the bills on the GST invoice website (the PDF made
 * when each bill was saved), put together in order. Nothing is added or changed.
 */

/** A GST bill and the copy saved with it */
export interface SavedBill {
  invoiceNo: string;
  date: Date;
  /** Number in its series (INV/2026-27/021 → 21), for the order on the same day */
  seq: number;
  /** The saved PDF, in the attachments collection (missing for old imported bills) */
  attachmentId?: string;
}

const toDate = (value: any): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') return value.toDate();
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "2026-11-05" (the bill date) → that day at noon; else the fallback date. */
export function billDate(text: string | undefined, fallback?: any): Date | null {
  const m = String(text || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return toDate(fallback);
}

export const sameMonth = (date: Date, year: number, month: number) => date.getFullYear() === year && date.getMonth() === month;

export const monthName = (year: number, month: number) =>
  new Date(year, month, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });

/** A bill from the `invoices` collection. */
export function savedBillFromInvoice(data: any): SavedBill | null {
  const date = billDate(data.invoiceDate, data.createdAt);
  if (!date) return null;
  return {
    invoiceNo: String(data.invoiceNo || ''),
    date,
    seq: Number(data.seq) || 0,
    attachmentId: typeof data.attachmentId === 'string' && data.attachmentId ? data.attachmentId : undefined,
  };
}

/** Bill order: by date, then by invoice number. */
export function sortBills<T extends SavedBill>(bills: T[]): T[] {
  return [...bills].sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      a.seq - b.seq ||
      a.invoiceNo.localeCompare(b.invoiceNo, 'en', { numeric: true })
  );
}
