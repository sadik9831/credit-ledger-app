/**
 * Firebase setup — PHONES (React Native Firebase, native SDK).
 *
 * The Firebase project is configured natively from google-services.json (see app.json →
 * android.googleServicesFile), so no web config / initializeApp call is needed here.
 *
 * Firestore keeps an offline copy of the data on the device by default: the app shows the
 * last known data instantly, works without internet, uploads offline changes later, and
 * downloads only what changed. Login is also kept natively until the user logs out.
 *
 * Website builds use firebaseConfig.web.js (Firebase JS SDK) instead.
 */
import { getApp } from '@react-native-firebase/app';
import { getAuth } from '@react-native-firebase/auth';
import { initializeFirestore, getFirestore } from '@react-native-firebase/firestore';

const app = getApp();

export const auth = getAuth(app);

// Settings must be applied once, before the first read/write/listener.
let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    // Skip undefined fields on write instead of failing (matches the previous setup)
    ignoreUndefinedProperties: true,
    // Offline disk cache is on by default; keep up to 200 MB of data on the device
    cacheSizeBytes: 200 * 1024 * 1024,
  });
} catch {
  dbInstance = getFirestore(app);
}

export const db = dbInstance;
