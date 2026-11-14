export type DateRange = 'all' | 'today' | 'week' | 'month' | 'last30' | 'custom';

export interface DateFilterOption {
  id: DateRange;
  label: string;
}

export const DATE_FILTER_OPTIONS: DateFilterOption[] = [
  { id: 'all', label: 'All Time' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This Week' },
  { id: 'month', label: 'This Month' },
  { id: 'last30', label: 'Last 30 Days' },
  { id: 'custom', label: '📅 Custom Period' },
];

/**
 * Safely extracts millisecond timestamp from Firestore Timestamp, Date object, ISO string, or transaction object.
 * Prioritizes the user-specified transaction date so transactions sort strictly according to date.
 */
export function getTransactionTimestamp(rawDateOrTx: any): number {
  if (!rawDateOrTx) return 0;

  // If a full transaction object was passed, prioritize transaction date first
  if (
    typeof rawDateOrTx === 'object' &&
    !('seconds' in rawDateOrTx) &&
    !(rawDateOrTx instanceof Date)
  ) {
    if (rawDateOrTx.date) {
      const dateMs = getTransactionTimestamp(rawDateOrTx.date);
      if (dateMs > 0) return dateMs;
    }
    if (rawDateOrTx.invoiceDate) {
      const invMs = new Date(rawDateOrTx.invoiceDate).getTime();
      if (!isNaN(invMs) && invMs > 0) return invMs;
    }
    if (rawDateOrTx.createdAt) {
      const createdMs = getTransactionTimestamp(rawDateOrTx.createdAt);
      if (createdMs > 0) return createdMs;
    }
  }

  // Raw date value parsing
  if (typeof rawDateOrTx === 'object' && 'seconds' in rawDateOrTx) {
    const s = Number(rawDateOrTx.seconds) || 0;
    const ns = Number(rawDateOrTx.nanoseconds) || 0;
    return s * 1000 + Math.round(ns / 1000000);
  }
  if (rawDateOrTx instanceof Date) {
    return rawDateOrTx.getTime();
  }
  if (typeof rawDateOrTx === 'number') {
    return rawDateOrTx > 10000000000 ? rawDateOrTx : rawDateOrTx * 1000;
  }
  const parsed = new Date(rawDateOrTx).getTime();
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Returns YYYY-MM-DD string for input fields
 */
export function formatDateToYMD(rawDate?: any): string {
  if (!rawDate) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const ms = getTransactionTimestamp(rawDate);
  if (!ms) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Checks if a Firestore timestamp, JS Date, or seconds/ms number falls within the selected date range.
 */
export function isDateInRange(
  rawDate: any,
  range: DateRange,
  customStart?: string | Date,
  customEnd?: string | Date
): boolean {
  if (range === 'all') return true;
  if (!rawDate) return false;

  const timestampMs = getTransactionTimestamp(rawDate);
  if (!timestampMs || isNaN(timestampMs)) return true;

  const now = new Date();
  const txDate = new Date(timestampMs);

  switch (range) {
    case 'today': {
      return (
        txDate.getFullYear() === now.getFullYear() &&
        txDate.getMonth() === now.getMonth() &&
        txDate.getDate() === now.getDate()
      );
    }
    case 'week': {
      // Current week (Sunday start)
      const dayOfWeek = now.getDay();
      const startOfWeek = new Date(now);
      startOfWeek.setDate(now.getDate() - dayOfWeek);
      startOfWeek.setHours(0, 0, 0, 0);
      return timestampMs >= startOfWeek.getTime();
    }
    case 'month': {
      return (
        txDate.getFullYear() === now.getFullYear() &&
        txDate.getMonth() === now.getMonth()
      );
    }
    case 'last30': {
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      return timestampMs >= thirtyDaysAgo.getTime();
    }
    case 'custom': {
      if (customStart) {
        const start = new Date(customStart);
        start.setHours(0, 0, 0, 0);
        if (!isNaN(start.getTime()) && timestampMs < start.getTime()) {
          return false;
        }
      }
      if (customEnd) {
        const end = new Date(customEnd);
        end.setHours(23, 59, 59, 999);
        if (!isNaN(end.getTime()) && timestampMs > end.getTime()) {
          return false;
        }
      }
      return true;
    }
    default:
      return true;
  }
}

/**
 * Safely converts a Firestore timestamp or date object into a human-readable string.
 */
export function formatDate(rawDate: any, locale = 'en-IN'): string {
  if (!rawDate) return '—';
  try {
    const timestampMs = getTransactionTimestamp(rawDate);
    if (!timestampMs) return '—';
    const dateObj = new Date(timestampMs);
    return dateObj.toLocaleDateString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '—';
  }
}
