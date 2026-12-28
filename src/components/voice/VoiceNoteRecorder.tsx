/**
 * Records a voice note (up to 2 minutes) to keep with an entry, like a bill photo: record,
 * listen to it, then keep it or record again.
 *
 * Notes are small (AAC, one channel, 32 kbit/s ≈ 4 KB a second), so 2 minutes stays well inside
 * what one stored file may hold.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
} from 'expo-audio';
import { useTheme } from '../../context/ThemeContext';
import { formatDuration, MAX_PHOTO_DATA_LENGTH, uriToDataUrl, type BillAttachment } from '../../utils/billAttachment';
import { VoiceNotePlayer } from './VoiceNotePlayer';

export const MAX_VOICE_NOTE_SECONDS = 120;

const VOICE_NOTE_OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 22050,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { extension: '.m4a', outputFormat: 'mpeg4', audioEncoder: 'aac', sampleRate: 22050 },
  ios: { ...RecordingPresets.LOW_QUALITY.ios, sampleRate: 22050 },
  web: { mimeType: 'audio/webm', bitsPerSecond: 32000 },
};

type Phase = 'starting' | 'recording' | 'stopping' | 'recorded' | 'saving' | 'error';

const pad = (n: number) => String(n).padStart(2, '0');
function noteName(ext: string): string {
  const d = new Date();
  return `Voice_note_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}.${ext}`;
}

export function VoiceNoteRecorder({ onSave, onClose }: { onSave: (note: BillAttachment) => void; onClose: () => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const recorder = useAudioRecorder(VOICE_NOTE_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 250);
  const [phase, setPhase] = useState<Phase>('starting');
  const [problem, setProblem] = useState<'not-allowed' | 'failed' | 'too-long' | null>(null);
  const [recordedUri, setRecordedUri] = useState<string | null>(null);
  const [recordedSec, setRecordedSec] = useState(0);
  const phaseRef = useRef<Phase>('starting');
  const closedRef = useRef(false);
  const limitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const moveTo = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const fail = (what: 'not-allowed' | 'failed' | 'too-long') => {
    setProblem(what);
    moveTo('error');
  };

  const clearLimit = () => {
    if (limitTimer.current) clearTimeout(limitTimer.current);
    limitTimer.current = null;
  };

  /** Records once the microphone is allowed (stops by itself at 2 minutes) */
  const record = async (allowed: boolean) => {
    if (closedRef.current) return;
    if (!allowed) {
      fail('not-allowed');
      return;
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      if (closedRef.current) return;
      recorder.record();
      moveTo('recording');
      clearLimit();
      limitTimer.current = setTimeout(() => stop(), MAX_VOICE_NOTE_SECONDS * 1000);
    } catch (error) {
      console.warn('Voice note recording did not start', error);
      fail('failed');
    }
  };

  const askAndRecord = () =>
    requestRecordingPermissionsAsync()
      .then((permission) => record(permission.granted))
      .catch((error) => {
        console.warn('Microphone permission not asked', error);
        if (!closedRef.current) fail('failed');
      });

  /** Record again (or try again after a problem) */
  const recordAgain = () => {
    setProblem(null);
    setRecordedUri(null);
    moveTo('starting');
    askAndRecord();
  };

  const stop = async () => {
    if (phaseRef.current !== 'recording') return;
    clearLimit();
    moveTo('stopping');
    const seconds = Math.round((recorder.getStatus().durationMillis || recorderState.durationMillis) / 1000);
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      if (closedRef.current) return;
      setRecordedUri(recorder.uri);
      setRecordedSec(Math.max(1, Math.min(MAX_VOICE_NOTE_SECONDS, seconds)));
      moveTo(recorder.uri ? 'recorded' : 'error');
      if (!recorder.uri) setProblem('failed');
    } catch (error) {
      console.warn('Voice note recording did not stop', error);
      fail('failed');
    }
  };

  // Start at once; stop (without keeping) when the window closes
  useEffect(() => {
    askAndRecord();
    return () => {
      closedRef.current = true;
      clearLimit();
      if (phaseRef.current === 'recording') {
        recorder.stop().catch(() => {
          // Already stopped
        });
      }
      setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {
        // Nothing to undo
      });
    };
    // Runs once, when the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const elapsed = Math.min(MAX_VOICE_NOTE_SECONDS, Math.floor(recorderState.durationMillis / 1000));

  const keep = async () => {
    if (!recordedUri) return;
    moveTo('saving');
    try {
      const read = await uriToDataUrl(recordedUri, 'audio/mp4');
      const base64 = read.slice(read.indexOf(',') + 1);
      const readType = read.match(/^data:([^;,]+)/)?.[1] ?? '';
      const mimeType = Platform.OS === 'web' ? readType || 'audio/webm' : 'audio/mp4';
      const data = `data:${mimeType};base64,${base64}`;
      if (data.length > MAX_PHOTO_DATA_LENGTH) {
        fail('too-long');
        return;
      }
      onSave({
        type: 'audio',
        name: noteName(mimeType.includes('webm') ? 'webm' : 'm4a'),
        mimeType,
        data,
        size: Math.round((base64.length * 3) / 4),
        durationSec: recordedSec,
      });
    } catch (error) {
      console.warn('Voice note could not be read', error);
      fail('failed');
    }
  };

  const close = () => {
    closedRef.current = true;
    onClose();
  };

  const recording = phase === 'recording';
  const left = Math.max(0, MAX_VOICE_NOTE_SECONDS - elapsed);

  return (
    <Modal visible transparent animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.overlay}>
        <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: colors.text }]}>🎤 Voice note</Text>
              <Text style={[styles.hint, { color: colors.textSecondary }]}>
                Speak your note, in any language. Up to 2 minutes.
              </Text>
            </View>
            <TouchableOpacity onPress={close} style={styles.closeBtn} accessibilityLabel="Cancel the voice note">
              <Text style={[styles.closeText, { color: colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          </View>

          {phase === 'starting' || phase === 'recording' || phase === 'stopping' ? (
            <View style={styles.recArea}>
              <TouchableOpacity
                onPress={stop}
                disabled={!recording}
                accessibilityRole="button"
                accessibilityLabel="Stop recording"
                style={[styles.recCircle, { backgroundColor: recording ? '#DC2626' : colors.surfaceSecondary }]}
              >
                {recording ? <View style={styles.stopSquare} /> : <ActivityIndicator color={colors.primary} />}
              </TouchableOpacity>
              <Text style={[styles.timer, { color: colors.text }]}>
                {recording ? `● ${formatDuration(elapsed)}` : phase === 'starting' ? 'Starting the microphone…' : 'Stopping…'}
              </Text>
              {recording ? (
                <Text style={[styles.small, { color: colors.textSecondary }]}>
                  Tap ⏹ when you finish{left <= 15 ? ` · ${left} seconds left` : ''}
                </Text>
              ) : null}
            </View>
          ) : null}

          {phase === 'recorded' || phase === 'saving' ? (
            <View style={{ gap: 14 }}>
              <VoiceNotePlayer uri={recordedUri} durationSec={recordedSec} colors={colors} />
              <View style={styles.buttonRow}>
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border, borderWidth: 1 }]}
                  onPress={recordAgain}
                  disabled={phase === 'saving'}
                >
                  <Text style={[styles.btnText, { color: colors.text }]}>🔁 Record again</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: colors.primary }]}
                  onPress={keep}
                  disabled={phase === 'saving'}
                  accessibilityLabel="Keep voice note"
                >
                  {phase === 'saving' ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={[styles.btnText, { color: '#fff' }]}>✓ Keep note</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          {phase === 'error' ? (
            <View style={[styles.problemBox, { backgroundColor: colors.dangerBg, borderColor: colors.dangerBorder }]}>
              <Text style={[styles.problemText, { color: colors.text }]}>
                {problem === 'not-allowed'
                  ? 'The microphone is not allowed for this app. Tap "Open settings" → Permissions → Microphone → Allow.'
                  : problem === 'too-long'
                    ? 'This note is too large to keep. Record a shorter one.'
                    : 'Could not record. Close any call or other recorder, then try again.'}
              </Text>
              <View style={styles.buttonRow}>
                {problem === 'not-allowed' ? (
                  <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary }]} onPress={() => Linking.openSettings()}>
                    <Text style={[styles.btnText, { color: '#fff' }]}>Open settings</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary }]} onPress={recordAgain}>
                  <Text style={[styles.btnText, { color: '#fff' }]}>🔁 Try again</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, gap: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start' },
  title: { fontSize: 17, fontWeight: '700' },
  hint: { fontSize: 12.5, marginTop: 3 },
  closeBtn: { paddingHorizontal: 8, paddingVertical: 2 },
  closeText: { fontSize: 20, fontWeight: '600' },
  recArea: { alignItems: 'center', gap: 8, paddingVertical: 6 },
  recCircle: { width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center' },
  stopSquare: { width: 26, height: 26, borderRadius: 4, backgroundColor: '#fff' },
  timer: { fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  small: { fontSize: 12 },
  buttonRow: { flexDirection: 'row', gap: 10 },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 14, fontWeight: '700' },
  problemBox: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 10 },
  problemText: { fontSize: 13.5, lineHeight: 19 },
});
