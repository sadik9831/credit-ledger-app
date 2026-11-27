/**
 * Firestore bridge — PHONES (Android/iOS).
 *
 * Uses React Native Firebase (native SDK): data is kept on the device (offline disk cache),
 * so the app opens instantly with the last known data and only downloads changes.
 * The API is the same modular API as the web SDK, so screens import from here on every platform.
 * Website builds use firestore.web.ts instead (Metro picks the .web.ts file automatically).
 */
export * from '@react-native-firebase/firestore';
