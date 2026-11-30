import { Linking, Alert, Platform } from 'react-native';
import { formatDate, getTransactionTimestamp } from './dateFilters';
import { getCreditRemainingBalances } from './partialPayments';
import { GST_INVOICE_SITE } from './gstInvoice';

export interface ReminderTransactionItem {
  id?: string;
  type: string;
  amount: number;
  description: string;
  date?: any;
  appliedToCredits?: { creditId?: string; amountPaid?: number }[];
}

export interface ReminderParams {
  customerName: string;
  place?: string;
  phone?: string;
  balance: number;
  businessName?: string;
  upiId?: string;
  transactions?: ReminderTransactionItem[];
}

/** Bills listed in a reminder (the oldest unpaid ones first); the rest are counted. */
const MAX_BILLS = 8;
/** Recent payments listed in a reminder. */
const MAX_PAYMENTS = 2;

/**
 * No amount is written as "₹ + figure": WhatsApp turns those into its own payment option, which
 * does not pay to the shop's UPI ID. The one way to pay is the payment link (payUpiLink).
 */
const plainAmount = (n: number) =>
  (Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const shortText = (text: string, max = 40) => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/**
 * Link to the payment page (invoice-web/pay.html): it opens the customer's UPI app with the shop's
 * UPI ID and the amount filled in, or shows a QR code / the UPI ID to copy.
 */
export function payUpiLink(upiId: string, businessName: string, amount: number, note: string): string {
  const parts = [`pa=${encodeURIComponent(upiId.trim()).replace('%40', '@')}`];
  if (businessName.trim()) parts.push(`pn=${encodeURIComponent(businessName.trim().slice(0, 40))}`);
  if (amount > 0) parts.push(`am=${(Math.round(amount * 100) / 100).toFixed(2)}`);
  if (note.trim()) parts.push(`tn=${encodeURIComponent(note.trim().slice(0, 40))}`);
  return `${GST_INVOICE_SITE}pay?${parts.join('&')}`;
}

/**
 * Builds a polite payment reminder:
 *  - the total due, with a payment link to the shop's UPI ID (when one is set in Settings),
 *  - only the bills that are still unpaid (what is left on each, oldest first) — cleared bills are not listed,
 *  - the last one or two payments received.
 */
export function buildReminderMessage({
  customerName,
  place,
  balance,
  businessName = 'Our Business',
  upiId,
  transactions = [],
}: ReminderParams): string {
  const displayName = customerName ? `${customerName}${place ? ` (${place})` : ''}` : 'Customer';

  let msg = `Namaste ${displayName},\n\n`;
  msg += `This is a gentle payment reminder from *${businessName}*.\n\n`;
  msg += `💰 *Total Due (₹): ${plainAmount(Math.abs(balance))}*\n`;
  const hasUpi = !!(upiId && upiId.trim());
  if (hasUpi && balance > 0) {
    msg += `👉 *Tap to pay by UPI:*\n${payUpiLink(upiId as string, businessName, balance, `Payment by ${customerName || 'customer'}`)}\n`;
  }

  if (transactions.length > 0) {
    // What is still unpaid on each bill (payments are matched to bills, oldest bill first)
    const remaining = getCreditRemainingBalances(transactions);
    const openBills = transactions
      .filter((t) => t.type === 'credit' && t.id && (remaining[t.id] ?? 0) > 0.005)
      .sort((a, b) => getTransactionTimestamp(a) - getTransactionTimestamp(b));

    if (openBills.length > 0) {
      msg += `\n📋 *Pending bills* (amounts in rupees)\n`;
      openBills.slice(0, MAX_BILLS).forEach((t) => {
        const left = remaining[t.id as string];
        const d = formatDate(t.date);
        const desc = shortText(t.description) || 'Credit purchase';
        const partlyPaid = left < (Number(t.amount) || 0) - 0.005;
        msg += `• ${d !== '—' ? `${d} · ` : ''}${desc} — *${plainAmount(left)}*`;
        msg += partlyPaid ? ` due (bill ${plainAmount(Number(t.amount) || 0)})\n` : '\n';
      });
      if (openBills.length > MAX_BILLS) {
        msg += `  _(+ ${openBills.length - MAX_BILLS} more pending bills)_\n`;
      }
    }

    const recentPayments = transactions
      .filter((t) => t.type === 'payment')
      .sort((a, b) => getTransactionTimestamp(b) - getTransactionTimestamp(a))
      .slice(0, MAX_PAYMENTS);
    if (recentPayments.length > 0) {
      msg += `\n✅ *Recent payments received*\n`;
      recentPayments.forEach((t) => {
        const d = formatDate(t.date);
        msg += `• ${d !== '—' ? `${d} — ` : ''}${plainAmount(Number(t.amount) || 0)}\n`;
      });
    }
  }

  msg += `\nKindly arrange to clear the pending balance at your earliest convenience.\n`;

  if (hasUpi) {
    msg += `\n💳 *UPI ID:* \`${(upiId as string).trim()}\`\n`;
    msg += `_(Google Pay, PhonePe, Paytm or BHIM)_\n`;
  }

  msg += `\nThank you for your valued business! 🙏\n*— ${businessName}*`;
  return msg;
}

/**
 * Cleans phone number for WhatsApp / SMS URL dispatch.
 * Removes spaces, dashes, parentheses.
 */
export function cleanPhoneNumber(phone?: string): string {
  if (!phone) return '';
  let cleaned = phone.replace(/[^0-9+]/g, '');
  // If Indian 10-digit number without country code, add 91
  if (cleaned.length === 10 && !cleaned.startsWith('+')) {
    cleaned = `91${cleaned}`;
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.substring(1);
  }
  return cleaned;
}

/**
 * Sends a WhatsApp reminder.
 */
export async function sendWhatsAppReminder(params: ReminderParams): Promise<boolean> {
  const message = buildReminderMessage(params);
  const phone = cleanPhoneNumber(params.phone);

  const encodedMessage = encodeURIComponent(message);

  // WhatsApp deep link format
  const whatsappUrl = phone
    ? `whatsapp://send?phone=${phone}&text=${encodedMessage}`
    : `whatsapp://send?text=${encodedMessage}`;
  const webUrl = phone
    ? `https://wa.me/${phone}?text=${encodedMessage}`
    : `https://api.whatsapp.com/send?text=${encodedMessage}`;

  try {
    const canOpen = await Linking.canOpenURL(whatsappUrl);
    if (canOpen) {
      await Linking.openURL(whatsappUrl);
      return true;
    } else {
      // Fallback to web link
      await Linking.openURL(webUrl);
      return true;
    }
  } catch (error) {
    console.warn('Error opening WhatsApp app, falling back to web:', error);
    try {
      await Linking.openURL(webUrl);
      return true;
    } catch {
      Alert.alert('Notice', 'Could not open WhatsApp on this device.');
      return false;
    }
  }
}

/**
 * Sends an SMS reminder.
 */
export async function sendSmsReminder(params: ReminderParams): Promise<boolean> {
  const message = buildReminderMessage(params);
  const phone = cleanPhoneNumber(params.phone);
  const encodedBody = encodeURIComponent(message);

  // Different separators on iOS vs Android for SMS body
  const separator = Platform.OS === 'ios' ? '&' : '?';
  const smsUrl = phone ? `sms:${phone}${separator}body=${encodedBody}` : `sms:${separator}body=${encodedBody}`;

  try {
    const canOpen = await Linking.canOpenURL(smsUrl);
    if (canOpen) {
      await Linking.openURL(smsUrl);
      return true;
    } else {
      Alert.alert('Notice', 'SMS messaging is not supported on this device.');
      return false;
    }
  } catch (error) {
    console.error('Error opening SMS:', error);
    Alert.alert('Error', 'Could not open SMS app.');
    return false;
  }
}
