import { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { betterBillReading, billAddsUp, groupPdfLines, parseBillText, type ParsedBill } from '../../utils/billPdf';
import { billPhotoAttachment, pickBillPdfToRead, pickBillPhotoToRead, type BillAttachment } from '../../utils/billAttachment';
import { showMessage } from '../../utils/dialogs';
import type { PdfTextResult } from '../../utils/pdfTextSource';
import { ImageTextReader } from './ImageTextReader';
import { PdfTextReader } from './PdfTextReader';

/** A photo keeps its first reading while it is read once more in another way */
type Reading = { kind: 'pdf'; base64: string } | { kind: 'photo'; dataUrl: string; smallCopy: boolean; first?: ParsedBill };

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

const NEEDS_INTERNET = ['NO_PDFJS', 'NO_TESSERACT', 'TIMEOUT'];

/**
 * "Read a bill": 📄 PDF · 📷 Camera · 🖼 Gallery. A PDF from billing software is read from its
 * text; a photo with the free Tesseract text reader (downloaded the first time). Both give the
 * same bill, checked on the bill screen.
 */
export function BillReadButtons({ onRead, onAttachment, needItems, hint }: Props) {
  const { colors } = useTheme();
  const [reading, setReading] = useState<Reading | null>(null);

  const done = (bill: ParsedBill | null | undefined, from: 'pdf' | 'photo', error?: string) => {
    setReading(null);
    if (!bill) {
      showMessage(
        'Bill not read',
        error && NEEDS_INTERNET.includes(error)
          ? 'Reading a bill needs the internet (the first time it also downloads the reader). Check the connection and try again.'
          : from === 'pdf'
            ? 'This PDF could not be opened. Type the bill details instead.'
            : 'This photo could not be read. Type the bill details instead.'
      );
      return;
    }
    if (!bill.hasText) {
      showMessage(
        'No text in this PDF',
        'This PDF is a scan or a photo. Take a photo of the bill with 📷 Camera, or pick a photo of it from 🖼 Gallery.'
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
    setReading({ kind: 'pdf', base64: picked.base64 });
  };

  const pickPhoto = async (source: 'camera' | 'gallery') => {
    const picked = await pickBillPhotoToRead(source);
    if (!picked) return;
    if (picked.attachment) onAttachment?.(picked.attachment);
    setReading({ kind: 'photo', dataUrl: picked.dataUrl, smallCopy: !picked.attachment && !!onAttachment });
  };

  const onPdfText = ({ pages, error }: PdfTextResult) => {
    if (error || !pages) done(null, 'pdf', error);
    else done(parseBillText(groupPdfLines(pages)), 'pdf');
  };

  /** A photo is read once; when its items do not add up to the total, once more in another way. */
  const onPhotoText = ({ pages, error }: PdfTextResult, psm: string): boolean => {
    const first = reading?.kind === 'photo' ? reading.first : undefined;
    if (error || !pages) {
      done(first, 'photo', error);
      return false;
    }
    const bill = parseBillText(groupPdfLines(pages));
    if (psm === '6' && !billAddsUp(bill)) {
      setReading((r) => (r?.kind === 'photo' ? { ...r, first: bill } : r));
      return true;
    }
    done(first ? betterBillReading(first, bill) : bill, 'photo');
    return false;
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
      <Text style={{ fontSize: 11.5, color: busy ? colors.primary : colors.textSecondary, marginTop: 5, fontWeight: busy ? '700' : '400' }}>
        {reading?.kind === 'photo'
          ? '⏳ Reading the photo… (up to a minute; the first time it also downloads the reader)'
          : reading
            ? '⏳ Reading the bill…'
            : (hint ?? 'A PDF from billing software reads best. For a paper bill, take a straight, close photo in good light.')}
      </Text>
      {reading?.kind === 'pdf' ? <PdfTextReader base64={reading.base64} onDone={onPdfText} /> : null}
      {reading?.kind === 'photo' ? (
        <ImageTextReader
          dataUrl={reading.dataUrl}
          onReading={onPhotoText}
          onSmallCopy={
            reading.smallCopy
              ? (small) => {
                  const attachment = billPhotoAttachment(small);
                  if (attachment) onAttachment?.(attachment);
                }
              : undefined
          }
        />
      ) : null}
    </View>
  );
}
