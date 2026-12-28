/** The language the microphone listens in, remembered on this phone (default Hindi / Urdu). */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isVoiceLang, type VoiceLang } from './voiceText';

const STORAGE_KEY = 'voice_lang';
let cached: VoiceLang | null = null;

export async function getVoiceLang(): Promise<VoiceLang> {
  if (cached) return cached;
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY);
    cached = isVoiceLang(saved) ? saved : 'hi-IN';
  } catch {
    cached = 'hi-IN';
  }
  return cached;
}

export function saveVoiceLang(lang: VoiceLang): void {
  cached = lang;
  AsyncStorage.setItem(STORAGE_KEY, lang).catch(() => {
    // Not saved: the choice still applies until the app is closed
  });
}
