/**
 * Firebase setup — WEBSITE (Firebase JS SDK).
 * Phones use firebaseConfig.js (React Native Firebase, configured from google-services.json).
 */
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { initializeFirestore, getFirestore, persistentLocalCache } from 'firebase/firestore';

// Web config for omni-project-1 (public identifiers; data is protected by firestore.rules)
const firebaseConfig = {
  apiKey: "AIzaSyCZS54vxyZWMh8Qu5OVuKABckhofOv5teE",
  authDomain: "omni-project-1.firebaseapp.com",
  projectId: "omni-project-1",
  storageBucket: "omni-project-1.firebasestorage.app",
  messagingSenderId: "273473449991",
  appId: "1:273473449991:web:ec6d6cd53d113f2ec17aa2",
  measurementId: "G-D8K2YDQL93"
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

// Browser login persists by default (IndexedDB) until logout
export const auth = getAuth(app);

// Browser keeps a local copy of the data in IndexedDB so reloads are fast.
// initializeFirestore may only run once per app; reuse the existing instance on hot reload.
let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache(),
    ignoreUndefinedProperties: true,
  });
} catch {
  dbInstance = getFirestore(app);
}

export const db = dbInstance;
