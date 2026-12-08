import { useState } from 'react';
import { ActivityIndicator, Platform, Text, TouchableOpacity, View } from 'react-native';
import { collection, doc, getDoc, getDocs, query, where } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { useTheme } from '../context/ThemeContext';
import { showMessage } from '../utils/dialogs';
import { shareNamedPdf } from '../utils/pdfExport';
import { monthName, sameMonth, savedBillFromInvoice, type SavedBill } from '../utils/gstBills';
import { mergeSavedBills } from '../utils/gstBillsPdf';

interface Props {
  userId: string;
}

/** The first month whose bills all have saved copies (bills before it came from the old website) */
const FIRST_MONTH = { year: 2026, month: 11 }; // December 2026
const monthIndex = (p: { year: number; month: number }) => p.year * 12 + p.month;

/** The GST bills (GST invoice website) dated in a month. */
export async function loadGstBills(userId: string, year: number, month: number): Promise<SavedBill[]> {
  const invoices = await getDocs(query(collection(db, 'invoices'), where('userId', '==', userId)));
  return invoices.docs
    .map((d) => savedBillFromInvoice(d.data()))
    .filter((bill): bill is SavedBill => !!bill && sameMonth(bill.date, year, month));
}

/** The PDF saved with a website bill (data URL), from the attachments collection. */
async function savedPdf(attachmentId: string): Promise<string | null> {
  const snap = await getDoc(doc(db, 'attachments', attachmentId));
  const data = snap.exists() ? (snap.data() as any)?.data : null;
  return typeof data === 'string' && data ? data : null;
}

/** Shares the PDF (phone) or opens it (web). */
async function deliverPdf(base64: string, name: string) {
  if (Platform.OS === 'web') {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return;
  }
  const fs = await import('expo-file-system/legacy');
  const tempUri = `${fs.cacheDirectory}gst-bills-${Date.now()}.pdf`;
  await fs.writeAsStringAsync(tempUri, base64, { encoding: fs.EncodingType.Base64 });
  await shareNamedPdf(tempUri, name);
}

/** Reports: the saved copies of a month's GST bills, joined in order in one PDF (GST audit). */
export function GstBillsCard({ userId }: Props) {
  const { colors } = useTheme();
  const today = new Date();
  // Last month to start with (the month a GST return is filed for), from December 2026 on
  const [period, setPeriod] = useState(() => {
    const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const last = { year: d.getFullYear(), month: d.getMonth() };
    return monthIndex(last) < monthIndex(FIRST_MONTH) ? FIRST_MONTH : last;
  });
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState('');

  const isCurrentMonth = period.year === today.getFullYear() && period.month === today.getMonth();
  const isFirstMonth = monthIndex(period) <= monthIndex(FIRST_MONTH);
  const step = (by: number) => {
    const d = new Date(period.year, period.month + by, 1);
    setPeriod({ year: d.getFullYear(), month: d.getMonth() });
    setLastResult('');
  };
  const label = monthName(period.year, period.month);

  const makePdf = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const bills = await loadGstBills(userId, period.year, period.month);
      if (!bills.length) {
        setLastResult(`No GST bills in ${label}.`);
        showMessage('No GST bills', `There are no GST bills dated in ${label}.`);
        return;
      }
      const merged = await mergeSavedBills(bills, savedPdf);
      setLastResult(
        `${merged.merged} bill${merged.merged === 1 ? '' : 's'} in the PDF${merged.missing.length ? ` · no saved copy: ${merged.missing.join(', ')}` : ''}`
      );
      if (!merged.base64) {
        showMessage('No saved copies', `None of the ${bills.length} GST bills of ${label} has a saved copy.`);
        return;
      }
      const fileMonth = `${period.year}-${String(period.month + 1).padStart(2, '0')}`;
      await deliverPdf(merged.base64, `GST_Bills_${fileMonth}`);
    } catch (error) {
      console.error('GST bills PDF failed:', error);
      showMessage('PDF not made', 'Could not make the GST bills PDF. Check the internet and try again.');
    } finally {
      setBusy(false);
    }
  };

  const arrow = (text: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={{ paddingHorizontal: 14, paddingVertical: 6, opacity: disabled ? 0.3 : 1 }}
      accessibilityLabel={text === '◀' ? 'Previous month' : 'Next month'}
    >
      <Text style={{ fontSize: 18, color: colors.primary, fontWeight: '700' }}>{text}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 12, padding: 14, marginBottom: 14 }}>
      <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>🧾 GST bills of a month</Text>
      <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
        The saved copies of the month&apos;s GST bills, joined in order in one PDF.
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 10 }}>
        {arrow('◀', () => step(-1), isFirstMonth)}
        <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text, minWidth: 150, textAlign: 'center' }}>{label}</Text>
        {arrow('▶', () => step(1), isCurrentMonth)}
      </View>
      <TouchableOpacity
        onPress={makePdf}
        disabled={busy}
        style={{ backgroundColor: colors.primary, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 10, opacity: busy ? 0.7 : 1 }}
      >
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>{`📄 Make PDF of ${label} GST bills`}</Text>
        )}
      </TouchableOpacity>
      {lastResult ? <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 8, textAlign: 'center' }}>{lastResult}</Text> : null}
    </View>
  );
}
