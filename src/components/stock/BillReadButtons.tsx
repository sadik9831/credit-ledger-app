import { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import type { ParsedBill } from '../../utils/billPdf';
import { billPhotoAttachment, pickBillPdfToRead, pickBillPhotoToRead, type BillAttachment } from '../../utils/billAttachment';
import { showMessage } from '../../utils/dialogs';
import { BillReader, type Reading } from './BillReader';

interface Props {
  /** The bill as read (checked on the next screen) */
  onRead: (bill: ParsedBill, from: 'pdf' | 'photo') => void;
  /** The PDF / photo, to keep with the entry */
  onAttachment?: (attachment: BillAttachment) => void;
  /** Only a bill with items is any use (stock in): say so when none are found */
  needItems?: boolean;
  /** Line under the buttons */
  hint?: string;
}

/** PDFs and photos share the same review screen in Stock and Vendors. */
export function BillReadButtons({ onRead, onAttachment, needItems, hint }: Props) {
  const { colors } = useTheme();
  const [reading, setReading] = useState<Reading | null>(null);

  const done = (bill?: ParsedBill, error?: string) => {
    if (!reading) return;
    const from = reading.kind;
    setReading(null);
    if (!bill?.hasText && error === 'TIMEOUT') {
      showMessage('Reading took too long', from === 'photo'
        ? 'Crop the photo to the bill and try again, or use a PDF with selectable text.'
        : 'Try a smaller PDF or a photo of the bill.');
      return;
    }
    if (!bill) {
      showMessage(
        'Bill not read',
        error === 'READER_FAILED'
          ? 'The bill reader could not start. Close and reopen the app, then try again.'
          : from === 'pdf'
            ? 'This PDF could not be opened. Type the bill details instead.'
            : 'This photo could not be read. Type the bill details instead.'
      );
      return;
    }
    if (!bill.hasText) {
      showMessage(
        from === 'photo' ? 'No readable text' : 'No text in this PDF',
        from === 'photo'
          ? 'Take a clear photo in good light and crop it to the bill.'
          : 'For a scanned PDF, use a screenshot from Gallery or take a photo of the bill.'
      );
      return;
    }
    if (needItems && bill.items.length === 0) {
      showMessage(
        'No items found',
        from === 'photo'
          ? 'No item lines could be read from this photo. Take it straight from above, close to the bill, in good light, and crop it to the item table.'
          : 'No item lines were found in this PDF.'
      );
      return;
    }
    onRead(bill, from);
  };

  const pickPdf = async () => {
    const picked = await pickBillPdfToRead();
    if (!picked) return;
    if (picked.attachment) onAttachment?.(picked.attachment);
    setReading({ kind: 'pdf', data: picked.base64 });
  };

  const pickPhoto = async (source: 'camera' | 'gallery') => {
    const picked = await pickBillPhotoToRead(source);
    if (!picked) return;
    if (picked.attachment) onAttachment?.(picked.attachment);
    setReading({ kind: 'photo', data: picked.dataUrl, smallCopy: !picked.attachment && !!onAttachment });
  };

  const busy = !!reading;
  const button = (label: string, onPress: () => void) => (
    <TouchableOpacity
      key={label}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      style={{
        flex: 1,
        alignItems: 'center',
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderStyle: 'dashed',
        borderColor: colors.primary,
        backgroundColor: colors.primarySoft,
        opacity: busy ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 13.5, fontWeight: '700', color: colors.primary }}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ marginBottom: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {button('📄 PDF', pickPdf)}
        {button('📷 Camera', () => pickPhoto('camera'))}
        {button('🖼 Gallery', () => pickPhoto('gallery'))}
      </View>
      {reading ? (
        <BillReader
          key={reading.kind}
          reading={reading}
          onDone={done}
          onScan={data => setReading({ kind: 'photo', data })}
          onCancel={() => setReading(null)}
          onSmallCopy={small => {
            const attachment = billPhotoAttachment(small);
            if (attachment) onAttachment?.(attachment);
          }}
        />
      ) : (
        <Text style={{ fontSize: 11.5, color: colors.textSecondary, marginTop: 5 }}>
          {hint ?? 'A PDF from billing software reads best. For a paper bill, take a straight, close photo in good light.'}
        </Text>
      )}
    </View>
  );
}
