import { Linking, Alert, Platform } from 'react-native';
import { getTransactionTimestamp } from './dateFilters';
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Nov 2026" (easier to read in a message than 30/11/2026). */
const readableDate = (raw: any): string => {
  const ms = getTransactionTimestamp(raw);
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

/**
 * Amounts: "5,037.19", "1", "6" — no "₹ + figure" anywhere: WhatsApp turns those into its own
 * payment option, which does not pay to the shop's UPI ID. The one way to pay is the payment link.
 */
const plainAmount = (n: number) => {
  const rounded = Math.round(n * 100) / 100;
  const whole = Number.isInteger(rounded);
  return rounded.toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  });
};

/** Long descriptions are cut at a word ("Invoice … (Hydraulic hose 1/2…"). */
const shortText = (text: string, max = 48) => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

/** Text for a link: spaces as "+" (shorter and easier to read than %20). */
const linkText = (text: string) => encodeURIComponent(text).replace(/%20/g, '+');

/**
 * Link to the payment page (invoice-web/pay.html): it opens the customer's UPI app with the shop's
 * UPI ID and the amount filled in, or shows a QR code / the UPI ID to copy.
 */
export function payUpiLink(upiId: string, businessName: string, amount: number, note: string): string {
  const parts = [`pa=${encodeURIComponent(upiId.trim()).replace('%40', '@')}`];
  if (amount > 0) parts.push(`am=${(Math.round(amount * 100) / 100).toFixed(2)}`);
  if (businessName.trim()) parts.push(`pn=${linkText(businessName.trim().slice(0, 40))}`);
  if (note.trim()) parts.push(`tn=${linkText(note.trim().slice(0, 40))}`);
  return `${GST_INVOICE_SITE}pay?${parts.join('&')}`;
}

/**
 * Builds a polite payment reminder:
 *  - the balance due,
 *  - only the bills that are still unpaid (oldest first; part-paid ones show bill / paid / due),
 *  - the last one or two payments received,
 *  - a payment link to the shop's UPI ID (when one is set in Settings).
 * WhatsApp formatting (*bold*) is left out for SMS.
 */
export function buildReminderMessage(
  { customerName, place, balance, businessName = 'Our Business', upiId, transactions = [] }: ReminderParams,
  options: { forSms?: boolean } = {}
): string {
  // Bold needs the text right next to the stars ("*Shop*", not "*Shop *")
  const bold = (text: string) => (options.forSms ? text.trim() : `*${text.trim()}*`);
  const shop = (businessName || '').replace(/\s+/g, ' ').trim() || 'Our Business';
  const name = (customerName || '').trim();
  const displayName = name ? `${name}${place && place.trim() ? ` (${place.trim()})` : ''}` : 'Customer';

  let msg = `Namaste ${displayName},\n\n`;
  msg += `This is a gentle payment reminder from ${bold(shop)}.\n\n`;
  msg += `💰 ${bold(`Balance due: ${plainAmount(Math.abs(balance))} rupees`)}\n`;

  if (transactions.length > 0) {
    // What is still unpaid on each bill (payments are matched to bills, oldest bill first)
    const remaining = getCreditRemainingBalances(transactions);
    const openBills = transactions
      .filter((t) => t.type === 'credit' && t.id && (remaining[t.id] ?? 0) > 0.005)
      .sort((a, b) => getTransactionTimestamp(a) - getTransactionTimestamp(b));

    if (openBills.length > 0) {
      msg += `\n🧾 ${bold('Pending bills')}\n`;
      openBills.slice(0, MAX_BILLS).forEach((t, index) => {
        const bill = Number(t.amount) || 0;
        const left = remaining[t.id as string];
        const date = readableDate(t.date);
        const desc = shortText(t.description) || 'Credit purchase';
        msg += `${index + 1}. ${date ? `${date} · ` : ''}${desc}\n`;
        msg +=
          left < bill - 0.005
            ? `     Bill ${plainAmount(bill)} · Paid ${plainAmount(bill - left)} · Due ${bold(plainAmount(left))}\n`
            : `     Due ${bold(plainAmount(left))}\n`;
      });
      if (openBills.length > MAX_BILLS) {
        msg += `     (+ ${openBills.length - MAX_BILLS} more pending bills)\n`;
      }
    }

    const recentPayments = transactions
      .filter((t) => t.type === 'payment')
      .sort((a, b) => getTransactionTimestamp(b) - getTransactionTimestamp(a))
      .slice(0, MAX_PAYMENTS);
    if (recentPayments.length > 0) {
      msg += `\n✅ ${bold('Payments received')}\n`;
      recentPayments.forEach((t) => {
        const date = readableDate(t.date);
        msg += `• ${date ? `${date}: ` : ''}${plainAmount(Number(t.amount) || 0)}\n`;
      });
    }
  }

  const upi = (upiId || '').trim();
  if (upi) {
    if (balance > 0) {
      msg += `\n👉 ${bold('Tap the link to pay by UPI')}\n`;
      msg += `${payUpiLink(upi, shop, balance, name ? `Payment by ${name}` : 'Payment')}\n`;
      msg += `Or pay to UPI ID: ${upi}\n`;
    } else {
      msg += `\nUPI ID: ${upi}\n`;
    }
  }

  msg += `\nKindly pay at your earliest convenience. Thank you 🙏\n${bold(shop)}`;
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
  const message = buildReminderMessage(params, { forSms: true });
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
