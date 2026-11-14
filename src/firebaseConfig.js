import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeAuth, getAuth, getReactNativePersistence } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache } from 'firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

// Your Firebase config from omni-project-1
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

// Persistent authentication across app restarts (keeps user logged in until explicit logout)
let authInstance;
if (Platform.OS === 'web') {
  authInstance = getAuth(app);
} else {
  try {
    authInstance = initializeAuth(app, {
      persistence: typeof getReactNativePersistence === 'function' ? getReactNativePersistence(AsyncStorage) : undefined,
    });
  } catch {
    authInstance = getAuth(app);
  }
}

// Persistent offline-first Firestore cache (eliminates 5-10 second loading latency)
let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache(),
    ignoreUndefinedProperties: true,
  });
} catch {
  const { getFirestore } = require('firebase/firestore');
  dbInstance = getFirestore(app);
}

export const auth = authInstance;
export const db = dbInstance;
