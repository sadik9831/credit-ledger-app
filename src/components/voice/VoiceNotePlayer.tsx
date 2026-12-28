/** Plays a voice note: ▶ / ⏸, how far it has played, and its length. */
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { formatDuration } from '../../utils/billAttachment';

/** The phone plays a file, so a saved note (kept as text in the database) is written to a cache file */
async function playableUri(data: string, mimeType: string, key: string): Promise<string> {
  if (Platform.OS === 'web') return data;
  const legacyFs = await import('expo-file-system/legacy');
  const base64 = data.includes('base64,') ? data.slice(data.indexOf('base64,') + 7) : data;
  const ext = mimeType.includes('webm') ? 'webm' : mimeType.includes('3gp') ? '3gp' : 'm4a';
  const uri = `${legacyFs.cacheDirectory}voice_note_${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`;
  const info = await legacyFs.getInfoAsync(uri);
  if (!info.exists) await legacyFs.writeAsStringAsync(uri, base64, { encoding: legacyFs.EncodingType.Base64 });
  return uri;
}

interface VoiceNotePlayerProps {
  /** A file / web address the player can open; null while it is being prepared */
  uri: string | null;
  durationSec?: number;
  colors: any;
  failed?: boolean;
}

export function VoiceNotePlayer({ uri, durationSec, colors, failed }: VoiceNotePlayerProps) {
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  const total = status.duration > 0 && isFinite(status.duration) ? status.duration : (durationSec ?? 0);
  const played = Math.min(status.currentTime || 0, total || Infinity);
  const share = total > 0 ? Math.min(1, played / total) : 0;

  const toggle = () => {
    if (status.playing) {
      player.pause();
      return;
    }
    // Played to the end: start again from the beginning
    if (status.didJustFinish || (total > 0 && played >= total - 0.25)) void player.seekTo(0);
    player.play();
  };

  return (
    <View style={styles.row}>
      <TouchableOpacity
        onPress={toggle}
        disabled={!uri || failed}
        accessibilityRole="button"
        accessibilityLabel={status.playing ? 'Pause voice note' : 'Play voice note'}
        style={[styles.playBtn, { backgroundColor: failed ? colors.border : colors.primary }]}
      >
        {!uri && !failed ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Text style={styles.playIcon}>{status.playing ? '⏸' : '▶'}</Text>
        )}
      </TouchableOpacity>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.trackFill, { width: `${share * 100}%`, backgroundColor: colors.primary }]} />
        </View>
        <Text style={[styles.time, { color: colors.textSecondary }]}>
          {failed ? 'Could not load the voice note' : `${formatDuration(played)} / ${formatDuration(total)}`}
        </Text>
      </View>
    </View>
  );
}

/** A saved voice note (data loaded from the database) made playable */
export function SavedVoiceNotePlayer({
  data,
  mimeType,
  noteKey,
  durationSec,
  colors,
}: {
  data: string;
  mimeType: string;
  /** Stable name for its cache file (the attachment id) */
  noteKey: string;
  durationSec?: number;
  colors: any;
}) {
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    playableUri(data, mimeType, noteKey)
      .then((ready) => {
        if (!cancelled) setUri(ready);
      })
      .catch((error) => {
        console.warn('Voice note could not be prepared', error);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [data, mimeType, noteKey]);

  return <VoiceNotePlayer uri={uri} durationSec={durationSec} colors={colors} failed={failed} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  playBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  playIcon: { color: '#fff', fontSize: 18, fontWeight: '700' },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  trackFill: { height: 6, borderRadius: 3 },
  time: { fontSize: 12, fontWeight: '600' },
});
