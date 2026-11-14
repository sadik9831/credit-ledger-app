import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';

export interface BillAttachment {
  type: 'image' | 'pdf';
  name: string;
  data: string; // Base64 data URL: data:image/jpeg;base64,... or data:application/pdf;base64,...
  mimeType: string;
  size?: number; // Size in bytes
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

  return {
    type: bill.type === 'pdf' ? 'pdf' : 'image',
    name: String(bill.name || (bill.type === 'pdf' ? 'Bill_Document.pdf' : 'Bill_Photo.jpg')).trim(),
    data: cleanData,
    mimeType: String(bill.mimeType || (bill.type === 'pdf' ? 'application/pdf' : 'image/jpeg')),
    size: rawSize,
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

/**
 * Picks an existing bill or receipt photo from the device photo gallery
 */
export async function pickBillFromLibrary(): Promise<BillAttachment | null> {
  try {
    const result = await ImagePicker.launchImageLibraryAsync({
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

    // Guard against oversized base64 strings (> 650 KB) that would exceed Firestore document limits
    if (data.length > 850000) {
      Alert.alert(
        'Image Too Large',
        'The selected photo is too high resolution for cloud storage. Please crop it or capture the bill using the Camera option.'
      );
      return null;
    }

    const calculatedSize =
      typeof asset.fileSize === 'number' && !isNaN(asset.fileSize) && asset.fileSize > 0
        ? asset.fileSize
        : Math.round((data.length * 3) / 4);

    return {
      type: 'image',
      name: asset.fileName || 'Bill_Photo.jpg',
      data,
      mimeType,
      size: calculatedSize,
    };
  } catch (error) {
    console.error('Error picking bill from gallery:', error);
    Alert.alert('Gallery Error', 'Could not pick image. Please try again.');
    return null;
  }
}

/**
 * Picks a PDF document or bill image file from device storage
 */
export async function pickBillFromDocument(): Promise<BillAttachment | null> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/*'],
      copyToCacheDirectory: true,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return null;
    }

    const asset = result.assets[0];
    const isPdf =
      asset.mimeType === 'application/pdf' ||
      (asset.name && asset.name.toLowerCase().endsWith('.pdf'));

    // Limit attachment size for smooth database sync (500 KB limit to stay well within Firestore 1MB)
    const MAX_FILE_SIZE = 500 * 1024;
    if (asset.size && asset.size > MAX_FILE_SIZE) {
      Alert.alert(
        'File Too Large',
        `The selected bill is ${(asset.size / (1024 * 1024)).toFixed(1)} MB. Please choose a document smaller than 500 KB or snap a photo with the camera for optimal syncing.`
      );
      return null;
    }

    const mimeType = asset.mimeType || (isPdf ? 'application/pdf' : 'image/jpeg');
    const data = await uriToDataUrl(asset.uri, mimeType);

    const calculatedSize =
      typeof asset.size === 'number' && !isNaN(asset.size) && asset.size > 0
        ? asset.size
        : Math.round((data.length * 3) / 4);

    return {
      type: isPdf ? 'pdf' : 'image',
      name: asset.name || (isPdf ? 'Bill_Document.pdf' : 'Bill_Document.jpg'),
      data,
      mimeType,
      size: calculatedSize,
    };
  } catch (error) {
    console.error('Error picking document:', error);
    Alert.alert('Document Error', 'Could not read document. Please try again.');
    return null;
  }
}

/**
 * Opens or shares a bill attachment (photo or PDF) for inspection and verification
 */
export async function openOrShareBillAttachment(attachment: BillAttachment) {
  try {
    if (Platform.OS === 'web') {
      if (attachment.type === 'pdf') {
        const base64Content = attachment.data.includes('base64,')
          ? attachment.data.split('base64,')[1]
          : attachment.data;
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
        window.open(attachment.data, '_blank');
      }
      return;
    }

    // Native: write to temporary cache and share/open
    const legacyFs = await import('expo-file-system/legacy');
    const base64Data = attachment.data.includes('base64,')
      ? attachment.data.split('base64,')[1]
      : attachment.data;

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
        dialogTitle: `Verify Bill: ${attachment.name}`,
      });
    } else {
      Alert.alert('Notice', 'Sharing is not available on this device');
    }
  } catch (error) {
    console.error('Error opening/sharing bill attachment:', error);
    Alert.alert('Open Error', 'Could not open or share the attached bill.');
  }
}
