/**
 * The listening window for every 🎤 button: listens in the chosen language (Hindi / Urdu,
 * Telugu, English, or Mix on Android 14+), shows the words as they are heard, and gives the
 * text back — as spoken or in English letters.
 *
 * One language: the phone stops at the end of the sentence. Mix: the phone keeps listening across
 * pauses and language changes (each part comes in on its own and they are joined), and stops 3
 * seconds after the last words — or when 🎤 is tapped.
 *
 * Speech is turned into text by the phone's own speech service (the Google app / "Speech
 * Recognition & Synthesis"); it needs the internet unless the language is downloaded on the phone.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
  type ExpoSpeechRecognitionOptions,
} from 'expo-speech-recognition';
import { useTheme } from '../../context/ThemeContext';
import { getVoiceLang, saveVoiceLang } from '../../utils/voiceLang';
import { hasIndianScript, MIX_LOCALES, toLatin, VOICE_LANGS, voiceLangName, type VoiceLang } from '../../utils/voiceText';

/** The on-device speech service that can switch languages within one sentence (Android 14+) */
const ON_DEVICE_SERVICE = 'com.google.android.as';

/** Mix stops by itself this long after the last words heard */
const MIX_SILENCE_MS = 3000;
/** …or this long after it starts, if nothing is heard at all */
const MIX_NOTHING_MS = 8000;
/** The most words to expect given to the phone */
const MAX_HINTS = 100;

/** Browser tests (development builds only) can pretend the phone has Mix */
const testHook = (): { mix?: boolean; installed?: string[] } | undefined =>
  __DEV__ ? (globalThis as { __voiceTest?: { mix?: boolean; installed?: string[] } }).__voiceTest : undefined;

let mixSupportCache: boolean | null = null;
/** "Mix" (language switching) is offered only on Android 14+ phones with the on-device service */
function mixSupported(): boolean {
  if (testHook()?.mix) return true;
  if (mixSupportCache !== null) return mixSupportCache;
  let supported = false;
  if (Platform.OS === 'android' && Number(Platform.Version) >= 34) {
    try {
      supported = ExpoSpeechRecognitionModule.getSpeechRecognitionServices().includes(ON_DEVICE_SERVICE);
    } catch {
      supported = false;
    }
  }
  mixSupportCache = supported;
  return supported;
}

const sameLanguage = (a: string, b: string) => {
  const norm = (l: string) => l.replace('_', '-').toLowerCase();
  return norm(a) === norm(b) || norm(a).split('-')[0] === norm(b).split('-')[0];
};

/** Which Mix languages are downloaded for the on-device service */
async function mixLanguages(): Promise<{ installed: string[]; missing: string[] }> {
  try {
    const hooked = testHook()?.installed;
    const { installedLocales } = hooked
      ? { installedLocales: hooked }
      : await ExpoSpeechRecognitionModule.getSupportedLocales({ androidRecognitionServicePackage: ON_DEVICE_SERVICE });
    const installed = MIX_LOCALES.filter((locale) => installedLocales.some((have) => sameLanguage(have, locale)));
    return { installed, missing: MIX_LOCALES.filter((locale) => !installed.includes(locale)) };
  } catch {
    return { installed: [], missing: [...MIX_LOCALES] };
  }
}

const localeName = (locale: string) =>
  locale.startsWith('hi') ? 'Hindi' : locale.startsWith('te') ? 'Telugu' : locale.startsWith('en') ? 'English' : locale;

type Phase = 'starting' | 'listening' | 'done' | 'error';
type Problem = { code: string; download?: string[] };

function problemText(problem: Problem, lang: VoiceLang): string {
  switch (problem.code) {
    case 'not-allowed':
      return 'The microphone is not allowed for this app. Tap "Open settings" → Permissions → Microphone → Allow.';
    case 'no-speech':
    case 'speech-timeout':
    case 'nomatch':
      return 'Did not hear anything clear. Tap 🎤 and speak a little louder, close to the phone.';
    case 'network':
      return 'No internet. Listening needs the internet, unless the language is downloaded on the phone.';
    case 'language-not-supported':
      return `This phone cannot listen in ${voiceLangName(lang)} yet. Download it below, or pick another language.`;
    case 'mix-needs-download':
      return 'Mix listens on the phone itself, so Hindi and Telugu must be downloaded first (once, on Wi-Fi is best).';
    case 'service-not-allowed':
      return 'The phone\'s speech service is off. Install or update the Google app, and turn on "Speech Recognition & Synthesis".';
    case 'busy':
      return 'The microphone is busy. Wait a second and try again.';
    case 'audio-capture':
      return 'Could not use the microphone. Close any call or recorder using it, then try again.';
    case 'unavailable':
      return 'This phone has no speech service. Install or update the Google app from the Play Store.';
    case 'too-many-requests':
      return 'Too many tries in a short time. Wait a minute and try again.';
    default:
      return 'Could not listen. Try again.';
  }
}

export interface VoiceInputModalProps {
  /** e.g. "Speak the description", "Say the customer's name" */
  title: string;
  /** Small line under the title, e.g. an example of what to say */
  hint?: string;
  /** text: show what was heard with "Use" buttons; search: use it as soon as it is heard */
  mode: 'text' | 'search';
  /** Words the phone should expect (customer / item names, shop words) — helps it get them right */
  hints?: string[];
  onResult: (text: string) => void;
  onClose: () => void;
}

export function VoiceInputModal({ title, hint, mode, hints, onResult, onClose }: VoiceInputModalProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [lang, setLang] = useState<VoiceLang>('hi-IN');
  const [phase, setPhase] = useState<Phase>('starting');
  const [live, setLive] = useState('');
  const [heard, setHeard] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [level, setLevel] = useState(0);
  const [downloadNote, setDownloadNote] = useState('');
  // Mix: the language the phone says it is hearing now
  const [hearing, setHearing] = useState('');
  // Set while one listening session is being stopped to start another (another language)
  const restartRef = useRef<VoiceLang | null>(null);
  const closedRef = useRef(false);
  // This session's words so far / whether it has ended with a result or a problem (events can
  // arrive before the screen updates, so they are kept here too)
  const liveRef = useRef('');
  const settledRef = useRef(false);
  // Each start gets a number, so a start still asking for the microphone gives way to a newer one
  const sessionRef = useRef(0);
  const startedRef = useRef(false);
  // Mix listens on across pauses: the finished parts so far, and the timer that ends it
  const continuousRef = useRef(false);
  const partsRef = useRef<string[]>([]);
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showMix = mixSupported();

  const clearSilence = () => {
    if (silenceTimer.current) clearTimeout(silenceTimer.current);
    silenceTimer.current = null;
  };

  /** Mix: stop listening when nothing more is heard for a while */
  const stopAfterSilence = (ms: number) => {
    clearSilence();
    silenceTimer.current = setTimeout(() => {
      silenceTimer.current = null;
      if (closedRef.current || settledRef.current || restartRef.current) return;
      try {
        ExpoSpeechRecognitionModule.stop();
      } catch {
        // Already stopped
      }
    }, ms);
  };

  const fail = (code: string, download?: string[]) => {
    clearSilence();
    settledRef.current = true;
    setProblem({ code, download });
    setPhase('error');
  };

  const begin = async (useLang: VoiceLang) => {
    const session = ++sessionRef.current;
    const current = () => session === sessionRef.current && !closedRef.current;
    liveRef.current = '';
    settledRef.current = false;
    startedRef.current = false;
    continuousRef.current = useLang === 'mix';
    partsRef.current = [];
    clearSilence();
    setPhase('starting');
    setLive('');
    setHeard([]);
    setProblem(null);
    setDownloadNote('');
    setHearing('');
    try {
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        fail('unavailable');
        return;
      }
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!current()) return;
      if (!permission.granted) {
        fail('not-allowed');
        return;
      }
      const options: ExpoSpeechRecognitionOptions = {
        lang: useLang === 'mix' ? 'hi-IN' : useLang,
        interimResults: true,
        maxAlternatives: 3,
        continuous: useLang === 'mix',
        volumeChangeEventOptions: { enabled: true, intervalMillis: 250 },
      };
      const expected = (hints ?? []).map((h) => h.trim()).filter(Boolean);
      const unique = expected.filter((h, i) => expected.indexOf(h) === i).slice(0, MAX_HINTS);
      if (unique.length) options.contextualStrings = unique;
      if (useLang === 'mix') {
        const { installed, missing } = await mixLanguages();
        if (!current()) return;
        if (installed.length < 2) {
          fail('mix-needs-download', missing);
          return;
        }
        options.lang = installed[0];
        options.androidRecognitionServicePackage = ON_DEVICE_SERVICE;
        // Switch as soon as another language is heard, only between the downloaded ones
        options.androidIntentOptions = {
          EXTRA_ENABLE_LANGUAGE_SWITCH: 'quick_response',
          EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES: installed,
          EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES: installed,
        };
      }
      startedRef.current = true;
      ExpoSpeechRecognitionModule.start(options);
    } catch (error) {
      console.warn('Speech recognition did not start', error);
      fail('unknown');
    }
  };

  // Start listening as soon as the window opens, in the language chosen last time
  useEffect(() => {
    let cancelled = false;
    getVoiceLang().then((saved) => {
      if (cancelled) return;
      const useLang = saved === 'mix' && !mixSupported() ? 'hi-IN' : saved;
      setLang(useLang);
      begin(useLang);
    });
    return () => {
      cancelled = true;
      closedRef.current = true;
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        // Not listening
      }
    };
    // Runs once, when the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useSpeechRecognitionEvent('start', () => {
    if (closedRef.current) return;
    setPhase('listening');
    if (continuousRef.current) stopAfterSilence(MIX_NOTHING_MS);
  });

  useSpeechRecognitionEvent('languagedetection', (event) => {
    if (event.detectedLanguage) setHearing(localeName(event.detectedLanguage));
  });

  useSpeechRecognitionEvent('volumechange', (event) => {
    setLevel(Math.max(0, Math.min(10, event.value)));
  });

  /** The words are in: show them (text) or give them back at once (search) */
  const finish = (texts: string[]) => {
    clearSilence();
    settledRef.current = true;
    liveRef.current = '';
    const unique = texts.filter((text, index) => texts.indexOf(text) === index);
    setHeard(unique);
    setLive('');
    setPhase('done');
    if (mode === 'search') {
      closedRef.current = true;
      onResult(unique[0]);
    }
  };

  useSpeechRecognitionEvent('result', (event) => {
    if (closedRef.current || restartRef.current || settledRef.current) return;
    const texts = event.results.map((r) => r.transcript.trim()).filter(Boolean);
    if (continuousRef.current) {
      // Mix: each finished part is kept; the part being spoken shows after them
      if (event.isFinal && texts[0]) partsRef.current.push(texts[0]);
      const shown = [...partsRef.current, event.isFinal ? '' : (texts[0] ?? '')].filter(Boolean).join(' ');
      liveRef.current = shown;
      setLive(shown);
      stopAfterSilence(MIX_SILENCE_MS);
      return;
    }
    if (!event.isFinal) {
      liveRef.current = texts[0] ?? '';
      setLive(liveRef.current);
      return;
    }
    if (texts.length) finish(texts);
  });

  useSpeechRecognitionEvent('nomatch', () => {
    // Mix: a part with no words is skipped; listening goes on
    if (closedRef.current || restartRef.current || settledRef.current || continuousRef.current) return;
    if (liveRef.current) finish([liveRef.current]);
    else fail('nomatch');
  });

  useSpeechRecognitionEvent('error', (event) => {
    if (closedRef.current || event.error === 'aborted' || restartRef.current || settledRef.current) return;
    // A stop with nothing final yet keeps what was heard so far
    if ((event.error === 'no-speech' || event.error === 'speech-timeout') && liveRef.current) {
      finish([liveRef.current]);
      return;
    }
    fail(event.error);
  });

  useSpeechRecognitionEvent('end', () => {
    setLevel(0);
    if (closedRef.current) return;
    const next = restartRef.current;
    if (next) {
      restartRef.current = null;
      begin(next);
      return;
    }
    // Some phones end without a final result: use what was heard last
    if (settledRef.current) return;
    if (liveRef.current) finish([liveRef.current]);
    else fail('no-speech');
  });

  const chooseLang = (next: VoiceLang) => {
    if (next === lang && phase !== 'error') return;
    setLang(next);
    saveVoiceLang(next);
    if (startedRef.current && (phase === 'listening' || phase === 'starting')) {
      restartRef.current = next;
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        restartRef.current = null;
        begin(next);
      }
    } else {
      begin(next);
    }
  };

  const micPressed = () => {
    if (phase === 'listening') {
      ExpoSpeechRecognitionModule.stop();
    } else if (phase !== 'starting') {
      begin(lang);
    }
  };

  const close = () => {
    closedRef.current = true;
    clearSilence();
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // Not listening
    }
    onClose();
  };

  const use = (text: string) => {
    closedRef.current = true;
    onResult(text);
  };

  const download = async (locale: string) => {
    try {
      const result = await ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale });
      setDownloadNote(
        result.status === 'download_success'
          ? `${localeName(locale)} is downloaded. Tap 🎤 to try again.`
          : result.status === 'download_scheduled'
            ? `${localeName(locale)} will download soon (it may wait for Wi-Fi). Try again after a few minutes.`
            : `Finish the download in the window that opened, then tap 🎤.`
      );
    } catch (error) {
      console.warn('Language download failed', error);
      setDownloadNote(
        'Could not start the download here. On the phone: Settings → Google → Voice / Speech → Offline speech recognition → add the language.'
      );
    }
  };

  const listening = phase === 'listening';
  const status =
    phase === 'starting'
      ? 'Starting the microphone…'
      : listening
        ? lang === 'mix'
          ? `Listening (Mix)… ${hearing ? `hearing ${hearing}` : 'speak now'}`
          : `Listening in ${voiceLangName(lang)}… speak now`
        : phase === 'done'
          ? 'Heard:'
          : '';

  const downloadFor =
    problem?.download ??
    (problem?.code === 'language-not-supported' && lang !== 'mix' ? [lang] : []);
  const canDownload = Platform.OS === 'android' && Number(Platform.Version) >= 33;
  const best = heard[0] ?? '';
  const latin = hasIndianScript(best) ? toLatin(best) : '';

  return (
    <Modal visible transparent animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.overlay}>
        <TouchableOpacity style={StyleSheet.absoluteFill} onPress={close} accessible={false} />
        <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: colors.text }]}>🎤 {title}</Text>
              {hint ? <Text style={[styles.hint, { color: colors.textSecondary }]}>{hint}</Text> : null}
            </View>
            <TouchableOpacity onPress={close} style={styles.closeBtn} accessibilityLabel="Close the microphone">
              <Text style={[styles.closeText, { color: colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.langRow}>
            {VOICE_LANGS.filter((l) => l.key !== 'mix' || showMix).map((l) => {
              const selected = l.key === lang;
              return (
                <TouchableOpacity
                  key={l.key}
                  onPress={() => chooseLang(l.key)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Listen in ${l.name}`}
                  style={[
                    styles.langChip,
                    { borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? colors.primary : colors.surface },
                  ]}
                >
                  <Text style={[styles.langText, { color: selected ? '#fff' : colors.text }]}>{l.label}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <View style={styles.micArea}>
            <TouchableOpacity
              onPress={micPressed}
              disabled={phase === 'starting'}
              accessibilityRole="button"
              accessibilityLabel={listening ? 'Stop listening' : 'Speak again'}
              style={[
                styles.micCircle,
                {
                  backgroundColor: listening ? colors.primary : colors.surfaceSecondary,
                  borderColor: listening ? colors.primary : colors.border,
                  transform: [{ scale: listening ? 1 + level / 25 : 1 }],
                },
              ]}
            >
              <Text style={styles.micIcon}>🎤</Text>
            </TouchableOpacity>
            <Text style={[styles.status, { color: colors.textSecondary }]}>
              {status || (phase === 'error' ? 'Tap 🎤 to try again' : '')}
            </Text>
            {listening ? (
              <Text style={[styles.tapToStop, { color: colors.textSecondary }]}>
                {lang === 'mix'
                  ? 'Pauses and language changes are fine. It stops 3 seconds after you finish, or tap 🎤.'
                  : 'Tap 🎤 when you finish'}
              </Text>
            ) : null}
          </View>

          {live ? (
            <View style={[styles.textBox, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
              <Text style={[styles.liveText, { color: colors.text }]} accessibilityLabel="Words heard so far">
                {live}
              </Text>
            </View>
          ) : null}

          {phase === 'done' && mode === 'text' ? (
            <View style={{ gap: 8 }}>
              <TouchableOpacity
                style={[styles.useBtn, { backgroundColor: colors.primary }]}
                onPress={() => use(best)}
                accessibilityLabel={latin ? 'Use as spoken' : 'Use this'}
              >
                <Text style={styles.useBtnLabel}>{latin ? '✓ Use as spoken' : '✓ Use this'}</Text>
                <Text style={styles.useBtnText}>{best}</Text>
              </TouchableOpacity>
              {latin ? (
                <TouchableOpacity
                  style={[styles.useBtn, { backgroundColor: colors.surfaceSecondary, borderColor: colors.primary, borderWidth: 1 }]}
                  onPress={() => use(latin)}
                  accessibilityLabel="Use in English letters"
                >
                  <Text style={[styles.useBtnLabel, { color: colors.primary }]}>✓ Use in English letters</Text>
                  <Text style={[styles.useBtnText, { color: colors.text }]}>{latin}</Text>
                </TouchableOpacity>
              ) : null}
              {heard.length > 1 ? (
                <View>
                  <Text style={[styles.orLabel, { color: colors.textSecondary }]}>Or did you say:</Text>
                  {heard.slice(1).map((other) => (
                    <TouchableOpacity
                      key={other}
                      onPress={() => setHeard([other, ...heard.filter((h) => h !== other)])}
                      style={[styles.altRow, { borderColor: colors.border }]}
                    >
                      <Text style={{ color: colors.text, fontSize: 14 }}>{other}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          {phase === 'error' && problem ? (
            <View style={[styles.problemBox, { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder }]}>
              <Text style={[styles.problemText, { color: colors.text }]}>{problemText(problem, lang)}</Text>
              {problem.code === 'not-allowed' ? (
                <TouchableOpacity style={[styles.smallBtn, { backgroundColor: colors.primary }]} onPress={() => Linking.openSettings()}>
                  <Text style={styles.smallBtnText}>Open settings</Text>
                </TouchableOpacity>
              ) : null}
              {canDownload && downloadFor.length ? (
                <View style={styles.downloadRow}>
                  {downloadFor.map((locale) => (
                    <TouchableOpacity
                      key={locale}
                      style={[styles.smallBtn, { backgroundColor: colors.primary }]}
                      onPress={() => download(locale)}
                    >
                      <Text style={styles.smallBtnText}>⬇ Download {localeName(locale)}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
              {downloadNote ? <Text style={[styles.problemText, { color: colors.text, marginTop: 6 }]}>{downloadNote}</Text> : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, gap: 12, maxHeight: '85%' },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start' },
  title: { fontSize: 17, fontWeight: '700' },
  hint: { fontSize: 12.5, marginTop: 3 },
  closeBtn: { paddingHorizontal: 8, paddingVertical: 2 },
  closeText: { fontSize: 20, fontWeight: '600' },
  langRow: { gap: 8 },
  langChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1 },
  langText: { fontSize: 14, fontWeight: '600' },
  micArea: { alignItems: 'center', gap: 6, paddingVertical: 4 },
  micCircle: { width: 84, height: 84, borderRadius: 42, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  micIcon: { fontSize: 36 },
  status: { fontSize: 13.5, fontWeight: '600', textAlign: 'center' },
  tapToStop: { fontSize: 11.5 },
  textBox: { borderWidth: 1, borderRadius: 10, padding: 12 },
  liveText: { fontSize: 16, fontStyle: 'italic' },
  useBtn: { borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
  useBtnLabel: { color: '#fff', fontSize: 12, fontWeight: '700', marginBottom: 2 },
  useBtnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  orLabel: { fontSize: 12, marginBottom: 4 },
  altRow: { borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12, marginBottom: 6 },
  problemBox: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
  problemText: { fontSize: 13.5, lineHeight: 19 },
  downloadRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  smallBtn: { alignSelf: 'flex-start', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  smallBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
