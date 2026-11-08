import { Linking, Alert, Platform } from 'react-native';
import { formatDate } from './dateFilters';

export interface ReminderTransactionItem {
  type: string;
  amount: number;
  description: string;
  date?: any;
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

/**
 * Builds a friendly, polite, and wise payment reminder message.
 * Wisely displays recent purchase descriptions, amounts, and payments breakdown.
 */
export function buildReminderMessage({
  customerName,
  place,
  balance,
  businessName = 'Our Business',
  upiId,
  transactions = [],
}: ReminderParams): string {
  const formattedBalance = `₹${Math.abs(balance).toLocaleString('en-IN')}`;
  const displayName = customerName ? `${customerName}${place ? ` (${place})` : ''}` : 'Customer';

  let msg = `Namaste ${displayName},\n\n`;
  msg += `This is a gentle payment reminder from *${businessName}*.\n\n`;
  msg += `💰 *Current Net Due:* *${formattedBalance}*\n`;

  // Itemized breakdown if transactions are provided
  if (transactions && transactions.length > 0) {
    // Sort transactions with newest first
    const sorted = [...transactions].sort((a, b) => {
      const aTime = a.date?.seconds || (a.date instanceof Date ? a.date.getTime() / 1000 : 0);
      const bTime = b.date?.seconds || (b.date instanceof Date ? b.date.getTime() / 1000 : 0);
      return bTime - aTime;
    });

    // Recent credit purchases
    const recentCredits = sorted.filter((t) => t.type === 'credit').slice(0, 5);
    const lastPayment = sorted.find((t) => t.type === 'payment');

    if (recentCredits.length > 0) {
      msg += `\n📋 *Recent Due / Bill Details:*\n`;
      recentCredits.forEach((t) => {
        const d = formatDate(t.date);
        const desc = t.description ? t.description.trim() : 'Credit Purchase';
        msg += `• ${d !== '—' ? `${d} - ` : ''}${desc}: ₹${t.amount.toLocaleString('en-IN')}\n`;
      });

      const totalCredits = sorted.filter((t) => t.type === 'credit').length;
      if (totalCredits > 5) {
        msg += `  _(+ ${totalCredits - 5} earlier credit records)_\n`;
      }
    }

    if (lastPayment) {
      const pDate = formatDate(lastPayment.date);
      msg += `\n✅ *Last Payment Recorded:* ₹${lastPayment.amount.toLocaleString('en-IN')}${pDate !== '—' ? ` (${pDate})` : ''}\n`;
    }
  }

  msg += `\nKindly arrange to clear the pending balance at your earliest convenience.\n`;

  if (upiId && upiId.trim()) {
    msg += `\n💳 *Direct UPI ID:* \`${upiId.trim()}\`\n`;
    msg += `_(You can pay via Google Pay, PhonePe, Paytm, or BHIM)_\n`;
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
