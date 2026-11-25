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
 * Returns DD/MM/YYYY string for input fields (Indian format)
 */
export function formatDateToDMY(rawDate?: any): string {
  if (!rawDate) {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  }
  const ms = getTransactionTimestamp(rawDate);
  if (!ms) {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  }
  const d = new Date(ms);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/**
 * Smart date parser: converts various input formats to a Date object preserving current time of day
 * Supports:
 * - DD/MM/YYYY (23/11/2026)
 * - DDMMYY (231126) → 23/11/2026
 * - DDMMYYYY (23112026) → 23/11/2026
 * - DD-MM-YYYY (23-11-2026)
 * - YYYY-MM-DD (2026-11-23)
 */
export function parseDateInput(input: string): Date | null {
  if (!input || !input.trim()) return null;

  const cleaned = input.trim().replace(/\s+/g, '');
  const now = new Date();
  let resultDate: Date | null = null;

  // Pattern 1: DDMMYY (6 digits) → DD/MM/20YY
  if (/^\d{6}$/.test(cleaned)) {
    const day = parseInt(cleaned.substring(0, 2), 10);
    const month = parseInt(cleaned.substring(2, 4), 10);
    const yearSuffix = parseInt(cleaned.substring(4, 6), 10);
    const year = 2000 + yearSuffix;

    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      resultDate = new Date(year, month - 1, day);
    }
  }
  // Pattern 2: DDMMYYYY (8 digits) → DD/MM/YYYY
  else if (/^\d{8}$/.test(cleaned)) {
    const day = parseInt(cleaned.substring(0, 2), 10);
    const month = parseInt(cleaned.substring(2, 4), 10);
    const year = parseInt(cleaned.substring(4, 8), 10);

    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= 2100) {
      resultDate = new Date(year, month - 1, day);
    }
  }
  // Pattern 3: DD/MM/YYYY or DD-MM-YYYY
  else {
    const dmyMatch = cleaned.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmyMatch) {
      const day = parseInt(dmyMatch[1], 10);
      const month = parseInt(dmyMatch[2], 10);
      let year = parseInt(dmyMatch[3], 10);
      if (year < 100) year = 2000 + year;

      if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= 2100) {
        resultDate = new Date(year, month - 1, day);
      }
    } else {
      // Pattern 4: YYYY-MM-DD (ISO format)
      const ymdMatch = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (ymdMatch) {
        const year = parseInt(ymdMatch[1], 10);
        const month = parseInt(ymdMatch[2], 10);
        const day = parseInt(ymdMatch[3], 10);

        if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= 2100) {
          resultDate = new Date(year, month - 1, day);
        }
      } else {
        const fallback = new Date(input);
        if (!isNaN(fallback.getTime())) {
          resultDate = fallback;
        }
      }
    }
  }

  if (resultDate && !isNaN(resultDate.getTime())) {
    // Preserve current time of day so morning vs evening entries on the same day sort correctly
    resultDate.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    return resultDate;
  }

  return null;
}

/**
 * Auto-formats date input as user types: 231126 → 23/11/2026, 23112026 → 23/11/2026
 */
export function formatDateInputAsTyping(input: string): string {
  const cleaned = input.replace(/[^\d]/g, '');

  if (cleaned.length <= 2) {
    return cleaned;
  } else if (cleaned.length <= 4) {
    return `${cleaned.slice(0, 2)}/${cleaned.slice(2)}`;
  } else if (cleaned.length === 6) {
    // 231126 → 23/11/2026
    return `${cleaned.slice(0, 2)}/${cleaned.slice(2, 4)}/20${cleaned.slice(4, 6)}`;
  } else if (cleaned.length <= 8) {
    return `${cleaned.slice(0, 2)}/${cleaned.slice(2, 4)}/${cleaned.slice(4)}`;
  }

  return `${cleaned.slice(0, 2)}/${cleaned.slice(2, 4)}/${cleaned.slice(4, 8)}`;
}

/**
 * Returns YYYY-MM-DD string for input fields (legacy support)
 * @deprecated Use formatDateToDMY for new code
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
 * Safely converts a Firestore timestamp or date object into a human-readable DD/MM/YYYY string.
 */
export function formatDate(rawDate: any): string {
  if (!rawDate) return '—';
  try {
    const timestampMs = getTransactionTimestamp(rawDate);
    if (!timestampMs) return '—';
    const dateObj = new Date(timestampMs);
    const day = String(dateObj.getDate()).padStart(2, '0');
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const year = dateObj.getFullYear();
    return `${day}/${month}/${year}`;
  } catch {
    return '—';
  }
}
