/**
 * Helpers for matching customers against phone contacts (duplicate detection).
 */

// Compare phone numbers by their last 10 digits so "+91 98765 43210" matches "9876543210"
export const normalizePhone = (phone?: string) => (phone || '').replace(/\D/g, '').slice(-10);

export const normalizeName = (name?: string) => (name || '').toLowerCase().trim().replace(/\s+/g, ' ');

/** Converts a Firestore Timestamp / Date / string to epoch milliseconds (0 if unknown). */
export const toMillis = (value: any): number => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.getTime === 'function') return value.getTime();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = new Date(value).getTime();
  return isNaN(parsed) ? 0 : parsed;
};
