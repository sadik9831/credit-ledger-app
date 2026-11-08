export type DateRange = 'all' | 'today' | 'week' | 'month' | 'last30';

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
];

/**
 * Checks if a Firestore timestamp, JS Date, or seconds/ms number falls within the selected date range.
 */
export function isDateInRange(rawDate: any, range: DateRange): boolean {
  if (range === 'all') return true;
  if (!rawDate) return false;

  let timestampMs: number;
  if (typeof rawDate === 'object' && 'seconds' in rawDate) {
    timestampMs = rawDate.seconds * 1000;
  } else if (rawDate instanceof Date) {
    timestampMs = rawDate.getTime();
  } else if (typeof rawDate === 'number') {
    timestampMs = rawDate > 10000000000 ? rawDate : rawDate * 1000;
  } else {
    timestampMs = new Date(rawDate).getTime();
  }

  if (isNaN(timestampMs)) return true;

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
      // Current week (Monday or Sunday start)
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
    let dateObj: Date;
    if (typeof rawDate === 'object' && 'seconds' in rawDate) {
      dateObj = new Date(rawDate.seconds * 1000);
    } else if (rawDate instanceof Date) {
      dateObj = rawDate;
    } else if (typeof rawDate === 'number') {
      dateObj = new Date(rawDate > 10000000000 ? rawDate : rawDate * 1000);
    } else {
      dateObj = new Date(rawDate);
    }
    return dateObj.toLocaleDateString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '—';
  }
}
