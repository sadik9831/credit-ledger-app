import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import * as Print from 'expo-print';
import { showMessage } from './dialogs';

export interface BillAttachment {
  /** A photo, a PDF, or a recorded voice note */
  type: 'image' | 'pdf' | 'audio';
  name: string;
  /**
   * Base64 data URL: data:image/jpeg;base64,... or data:application/pdf;base64,...
   * Present for a newly picked file and once loaded; NOT stored on transactions —
   * the file lives in the `attachments` collection (see utils/attachments.ts).
   */
  data?: string;
  mimeType: string;
  size?: number; // Size in bytes
  /** Id of the `attachments` document holding the file data */
  attachmentId?: string;
  /** Voice notes: length in seconds */
  durationSec?: number;
}

/** Default file name and type for each kind of file */
export function attachmentDefaults(type: BillAttachment['type']): { type: BillAttachment['type']; name: string; mimeType: string } {
  if (type === 'pdf') return { type: 'pdf', name: 'Bill_Document.pdf', mimeType: 'application/pdf' };
  if (type === 'audio') return { type: 'audio', name: 'Voice_note.m4a', mimeType: 'audio/mp4' };
  return { type: 'image', name: 'Bill_Photo.jpg', mimeType: 'image/jpeg' };
}

/** "0:42", "1:05" */
export function formatDuration(seconds?: number): string {
  if (!seconds || seconds < 0 || !isFinite(seconds)) return '0:00';
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * Sanitizes a bill attachment object so it only contains valid Firestore primitives.
 * Strips undefined/null values and calculates a fallback byte size if missing.
 */
export function sanitizeBillAttachment(bill: BillAttachment | null | undefined): BillAttachment | null {
  if (!bill || !bill.data || typeof bill.data !== 'string') {
    return null;
  }
  const cleanData = bill.data.trim();
  if (!cleanData) return null;

  const rawSize =
    typeof bill.size === 'number' && !isNaN(bill.size) && bill.size > 0
      ? Math.round(bill.size)
      : Math.round((cleanData.length * 3) / 4);

  const kind = attachmentDefaults(bill.type);
  return {
    type: kind.type,
    name: String(bill.name || kind.name).trim(),
    data: cleanData,
    mimeType: String(bill.mimeType || kind.mimeType),
    size: rawSize,
    ...(kind.type === 'audio' && typeof bill.durationSec === 'number' && bill.durationSec > 0
      ? { durationSec: Math.round(bill.durationSec) }
      : {}),
  };
}

/**
 * Formats byte size into human readable string (KB / MB)
 */
export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Reads any local file URI or blob into a Base64 Data URL
 */
export async function uriToDataUrl(uri: string, fallbackMime = 'image/jpeg'): Promise<string> {
  if (uri.startsWith('data:')) {
    return uri;
  }

  try {
    const response = await fetch(uri);
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Failed to read file as data URL'));
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    // Native fallback using expo-file-system legacy if fetch blob fails
    if (Platform.OS !== 'web') {
      try {
        const legacyFs = await import('expo-file-system/legacy');
        const base64 = await legacyFs.readAsStringAsync(uri, {
          encoding: legacyFs.EncodingType.Base64,
        });
        return `data:${fallbackMime};base64,${base64}`;
      } catch (err) {
        console.error('Fallback readAsStringAsync failed:', err);
      }
    }
    throw error;
  }
}

/**
 * Captures a bill or receipt photo directly using the device camera
 */
export async function pickBillFromCamera(): Promise<BillAttachment | null> {
  try {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(
        'Permission Required',
        'Camera permission is required to capture photos of bills and receipts.'
      );
      return null;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 0.35, // High compression keeps receipt text crisp while staying well under 250 KB
      base64: true,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return null;
    }

    const asset = result.assets[0];
    const mimeType = asset.mimeType || 'image/jpeg';
    const data = asset.base64
      ? `data:${mimeType};base64,${asset.base64}`
      : await uriToDataUrl(asset.uri, mimeType);

    const now = new Date();
    const timestamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${now.getTime().toString().slice(-4)}`;

    const calculatedSize =
      typeof asset.fileSize === 'number' && !isNaN(asset.fileSize) && asset.fileSize > 0
        ? asset.fileSize
        : Math.round((data.length * 3) / 4);

    return {
      type: 'image',
      name: asset.fileName || `Bill_Camera_${timestamp}.jpg`,
      data,
      mimeType,
      size: calculatedSize,
    };
  } catch (error) {
    console.error('Error capturing bill from camera:', error);
    Alert.alert('Camera Error', 'Could not capture photo. Please try again.');
    return null;
  }
}

/** A bill photo larger than this is not kept as it is (Firestore documents are limited to 1 MB) */
export const MAX_PHOTO_DATA_LENGTH = 850000;

/** A file picked from storage larger than this is not kept (Firestore documents are limited to 1 MB) */
const MAX_FILE_SIZE = 500 * 1024;

/** Says which picked files were not added, and why (one message for all of them) */
function reportSkipped(tooLarge: string[], overLimit: number, limit: number) {
  const lines: string[] = [];
  if (tooLarge.length) {
    lines.push(
      `Too large to keep (${tooLarge.length}): ${tooLarge.join(', ')}. ` +
        'A file must be under 500 KB; for a photo, use the Camera button or crop it.'
    );
  }
  if (overLimit > 0) {
    lines.push(`Only ${limit} more ${limit === 1 ? 'file fits' : 'files fit'} on this entry, so ${overLimit} ${overLimit === 1 ? 'was' : 'were'} left out.`);
  }
  if (lines.length) showMessage('Some files not added', lines.join('\n\n'));
}

/**
 * Picks bill / receipt photos from the device photo gallery — several at once, up to `limit`.
 * The phone can crop only a single photo, so photos picked together are kept as they are; when
 * only one more fits, the photo can be cropped as before.
 */
export async function pickBillsFromLibrary(limit: number): Promise<BillAttachment[]> {
  if (limit < 1) return [];
  try {
    const many = limit > 1;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      ...(many ? { allowsMultipleSelection: true, selectionLimit: limit } : { allowsEditing: true }),
      quality: 0.35, // High compression keeps receipt text crisp while staying well under 250 KB
      base64: true,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return [];
    }

    const picked: BillAttachment[] = [];
    const tooLarge: string[] = [];
    const assets = result.assets.slice(0, limit);
    for (const [index, asset] of assets.entries()) {
      const mimeType = asset.mimeType || 'image/jpeg';
      const data = asset.base64
        ? `data:${mimeType};base64,${asset.base64}`
        : await uriToDataUrl(asset.uri, mimeType);
      const name = asset.fileName || (assets.length > 1 ? `Bill_Photo_${index + 1}.jpg` : 'Bill_Photo.jpg');
      // Guard against oversized base64 strings that would exceed Firestore document limits
      if (data.length > MAX_PHOTO_DATA_LENGTH) {
        tooLarge.push(name);
        continue;
      }
      picked.push({ type: 'image', name, data, mimeType, size: Math.round((data.length * 3) / 4) });
    }
    reportSkipped(tooLarge, result.assets.length - assets.length, limit);
    return picked;
  } catch (error) {
    console.error('Error picking bill from gallery:', error);
    Alert.alert('Gallery Error', 'Could not pick image. Please try again.');
    return [];
  }
}

/**
 * Picks PDF documents or bill image files from device storage — several at once, up to `limit`.
 */
export async function pickBillsFromDocument(limit: number): Promise<BillAttachment[]> {
  if (limit < 1) return [];
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/*'],
      copyToCacheDirectory: true,
      multiple: limit > 1,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return [];
    }

    const picked: BillAttachment[] = [];
    const tooLarge: string[] = [];
    const assets = result.assets.slice(0, limit);
    for (const asset of assets) {
      const isPdf =
        asset.mimeType === 'application/pdf' ||
        (asset.name && asset.name.toLowerCase().endsWith('.pdf'));
      const name = asset.name || (isPdf ? 'Bill_Document.pdf' : 'Bill_Document.jpg');

      // Limit attachment size for smooth database sync (500 KB limit to stay well within Firestore 1MB)
      if (asset.size && asset.size > MAX_FILE_SIZE) {
        tooLarge.push(`${name} (${formatFileSize(asset.size)})`);
        continue;
      }

      const mimeType = asset.mimeType || (isPdf ? 'application/pdf' : 'image/jpeg');
      const data = await uriToDataUrl(asset.uri, mimeType);

      const calculatedSize =
        typeof asset.size === 'number' && !isNaN(asset.size) && asset.size > 0
          ? asset.size
          : Math.round((data.length * 3) / 4);

      picked.push({ type: isPdf ? 'pdf' : 'image', name, data, mimeType, size: calculatedSize });
    }
    reportSkipped(tooLarge, result.assets.length - assets.length, limit);
    return picked;
  } catch (error) {
    console.error('Error picking document:', error);
    Alert.alert('Document Error', 'Could not read document. Please try again.');
    return [];
  }
}

/**
 * A PDF bill picked to be read ("Fill from bill PDF"): its base64 for reading, and the bill
 * attachment for the entry when it is small enough to store (500 KB).
 */
export async function pickBillPdfToRead(): Promise<{ base64: string; attachment: BillAttachment | null } | null> {
  try {
    const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf'], copyToCacheDirectory: true });
    if (result.canceled || !result.assets || result.assets.length === 0) return null;
    const asset = result.assets[0];
    if (asset.size && asset.size > 8 * 1024 * 1024) {
      showMessage('File too large', 'This PDF is more than 8 MB. Choose the bill PDF itself.');
      return null;
    }
    const data = await uriToDataUrl(asset.uri, 'application/pdf');
    const base64 = data.slice(data.indexOf(',') + 1);
    const size = typeof asset.size === 'number' && asset.size > 0 ? asset.size : Math.round((base64.length * 3) / 4);
    const attachment: BillAttachment | null =
      size <= 500 * 1024
        ? { type: 'pdf', name: asset.name || 'Bill.pdf', data, mimeType: 'application/pdf', size }
        : null;
    return { base64, attachment };
  } catch (error) {
    console.error('Error picking bill PDF:', error);
    showMessage('PDF not opened', 'Could not open this PDF. Please try again.');
    return null;
  }
}

/**
 * A photo of a bill to read (camera or gallery), cropped to the bill: the picture for reading
 * (sharp enough for the text), and the bill attachment for the entry when it is small enough to
 * store (else the reader makes a smaller copy).
 */
export async function pickBillPhotoToRead(
  source: 'camera' | 'gallery'
): Promise<{ dataUrl: string; attachment: BillAttachment | null } | null> {
  try {
    if (source === 'camera') {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        showMessage('Camera not allowed', 'Allow the camera for this app to take a photo of the bill.');
        return null;
      }
    }
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, quality: 0.6, base64: true };
    const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
    if (result.canceled || !result.assets || result.assets.length === 0) return null;
    const asset = result.assets[0];
    const mimeType = asset.mimeType || 'image/jpeg';
    const dataUrl = asset.base64 ? `data:${mimeType};base64,${asset.base64}` : await uriToDataUrl(asset.uri, mimeType);
    const attachment: BillAttachment | null =
      dataUrl.length <= MAX_PHOTO_DATA_LENGTH
        ? { type: 'image', name: asset.fileName || 'Bill_Photo.jpg', data: dataUrl, mimeType, size: Math.round((dataUrl.length * 3) / 4) }
        : null;
    return { dataUrl, attachment };
  } catch (error) {
    console.error('Error picking bill photo:', error);
    showMessage('Photo not opened', 'Could not open the photo. Please try again.');
    return null;
  }
}

/** A smaller copy of a bill photo (made by the reader) as the entry's bill attachment */
export function billPhotoAttachment(dataUrl: string): BillAttachment | null {
  if (!dataUrl.startsWith('data:image/') || dataUrl.length > MAX_PHOTO_DATA_LENGTH) return null;
  return { type: 'image', name: 'Bill_Photo.jpg', data: dataUrl, mimeType: 'image/jpeg', size: Math.round((dataUrl.length * 3) / 4) };
}

/**
 * Shows a PDF bill for checking, without sending it anywhere.
 * Android: opens it in the phone's PDF viewer app; if none is installed, falls back to the system print
 * preview (scrollable view of every page; printing or saving
 * from there is optional). Web: opens the PDF in a new browser tab.
 */
export async function previewBillPdf(attachment: BillAttachment) {
  const data = attachment.data;
  if (!data) {
    Alert.alert('Please wait', 'The bill is still loading. Try again in a moment.');
    return;
  }
  if (Platform.OS === 'web') {
    await openOrShareBillAttachment(attachment);
    return;
  }

  // Android: open in the phone's PDF viewer app (Drive PDF viewer, Adobe, etc.)
  if (Platform.OS === 'android') {
    try {
      const legacyFs = await import('expo-file-system/legacy');
      const IntentLauncher = await import('expo-intent-launcher');
      const base64Data = data.includes('base64,') ? data.split('base64,')[1] : data;
      const safeName = (attachment.name || 'bill.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
      const fileUri = `${legacyFs.cacheDirectory}${/\.pdf$/i.test(safeName) ? safeName : `${safeName}.pdf`}`;
      await legacyFs.writeAsStringAsync(fileUri, base64Data, { encoding: legacyFs.EncodingType.Base64 });
      const contentUri = await legacyFs.getContentUriAsync(fileUri);
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: contentUri,
        type: attachment.mimeType || 'application/pdf',
        flags: 1, // FLAG_GRANT_READ_URI_PERMISSION: lets the viewer app read the file
      });
      return;
    } catch (error) {
      // No PDF app installed (or it failed) — fall back to the built-in print preview below
      console.warn('Opening PDF in viewer app failed, using print preview:', error);
    }
  }

  const uri = data.startsWith('data:')
    ? data
    : `data:${attachment.mimeType || 'application/pdf'};base64,${data}`;
  try {
    await Print.printAsync({ uri });
  } catch (error: any) {
    // iOS rejects when the preview is closed without printing — that's fine
    const message = String(error?.message || '');
    if (/cancel|did not complete|not completed/i.test(message)) return;
    console.error('PDF preview error:', error);
    Alert.alert('Could not open PDF', 'Use Share to open it in another app.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Share', onPress: () => openOrShareBillAttachment(attachment) },
    ]);
  }
}

/**
 * Shares a bill attachment (photo or PDF) via the system share sheet (WhatsApp, Drive, etc.)
 */
export async function openOrShareBillAttachment(attachment: BillAttachment) {
  // Stored bills are downloaded on demand; callers pass the loaded file
  const data = attachment.data;
  if (!data) {
    Alert.alert('Please wait', 'The bill is still loading. Try again in a moment.');
    return;
  }
  try {
    if (Platform.OS === 'web') {
      if (attachment.type === 'pdf') {
        const base64Content = data.includes('base64,')
          ? data.split('base64,')[1]
          : data;
        const byteCharacters = atob(base64Content);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: attachment.mimeType || 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        window.open(blobUrl, '_blank');
      } else {
        window.open(data, '_blank');
      }
      return;
    }

    // Native: write to temporary cache and share/open
    const legacyFs = await import('expo-file-system/legacy');
    const base64Data = data.includes('base64,')
      ? data.split('base64,')[1]
      : data;

    const safeFileName = (attachment.name || (attachment.type === 'pdf' ? 'bill.pdf' : 'bill.jpg')).replace(
      /[^a-zA-Z0-9._-]/g,
      '_'
    );
    const tempFileUri = `${legacyFs.cacheDirectory}${safeFileName}`;

    await legacyFs.writeAsStringAsync(tempFileUri, base64Data, {
      encoding: legacyFs.EncodingType.Base64,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(tempFileUri, {
        mimeType: attachment.mimeType,
        dialogTitle: attachment.type === 'audio' ? `Voice note: ${attachment.name}` : `Verify Bill: ${attachment.name}`,
      });
    } else {
      Alert.alert('Notice', 'Sharing is not available on this device');
    }
  } catch (error) {
    console.error('Error opening/sharing bill attachment:', error);
    Alert.alert('Open Error', 'Could not open or share the attached bill.');
  }
}
