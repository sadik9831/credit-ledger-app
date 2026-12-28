import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  Modal,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ZoomableImage } from './ZoomableImage';
import {
  BillAttachment,
  formatDuration,
  formatFileSize,
  pickBillFromCamera,
  pickBillsFromLibrary,
  pickBillsFromDocument,
  openOrShareBillAttachment,
  previewBillPdf,
} from '../utils/billAttachment';
import { MAX_BILL_FILES, useResolvedAttachment } from '../utils/attachments';
import { VoiceNoteRecorder } from './voice/VoiceNoteRecorder';
import { SavedVoiceNotePlayer } from './voice/VoiceNotePlayer';

interface BillAttachmentPickerProps {
  /** The entry's files, in order (a saved one carries only a reference until it is loaded) */
  attachments: BillAttachment[];
  onAttachmentsChange: (attachments: BillAttachment[]) => void;
  colors: any;
  isDark: boolean;
}

/**
 * "Bill / Receipt Proof" in the entry form: up to MAX_BILL_FILES photos / PDFs / voice notes.
 * Camera adds one photo at a time; Gallery and PDF can pick several at once; Voice records a
 * note. Each file has its own ✕.
 */
export function BillAttachmentPicker({ attachments, onAttachmentsChange, colors }: BillAttachmentPickerProps) {
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const room = MAX_BILL_FILES - attachments.length;

  const add = async (pick: () => Promise<BillAttachment[]>) => {
    setLoading(true);
    try {
      const picked = await pick();
      if (picked.length) onAttachmentsChange([...attachments, ...picked].slice(0, MAX_BILL_FILES));
    } finally {
      setLoading(false);
    }
  };

  const handleCamera = () =>
    add(async () => {
      const photo = await pickBillFromCamera();
      return photo ? [photo] : [];
    });
  const handleGallery = () => add(() => pickBillsFromLibrary(room));
  const handleDocument = () => add(() => pickBillsFromDocument(room));
  const removeAt = (index: number) => onAttachmentsChange(attachments.filter((_, i) => i !== index));

  return (
    <View style={[styles.container, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text }]}>📎 Bill / Receipt Proof</Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {attachments.length === 0
              ? 'Optional • Snap a photo, pick photos / PDFs (several at once), or record a voice note'
              : `${attachments.length} ${attachments.length === 1 ? 'file' : 'files'} attached • ✕ removes one`}
          </Text>
        </View>
      </View>

      {attachments.map((attachment, index) => (
        <AttachedFileRow
          key={attachment.attachmentId ?? `new-${index}-${attachment.name}`}
          attachment={attachment}
          onRemove={() => removeAt(index)}
          colors={colors}
        />
      ))}

      {loading ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Processing bill files...</Text>
        </View>
      ) : room > 0 ? (
        <>
          {attachments.length > 0 ? (
            <Text style={[styles.addMoreLabel, { color: colors.textSecondary }]}>➕ Add more</Text>
          ) : null}
          <View style={styles.buttonsRow}>
            <TouchableOpacity
              style={[styles.pickBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
              onPress={handleCamera}
              activeOpacity={0.7}
            >
              <Text style={styles.pickBtnIcon}>📸</Text>
              <Text style={[styles.pickBtnText, { color: colors.text }]}>Camera</Text>
              <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>Snap bill</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.pickBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
              onPress={handleGallery}
              activeOpacity={0.7}
            >
              <Text style={styles.pickBtnIcon}>🖼️</Text>
              <Text style={[styles.pickBtnText, { color: colors.text }]}>Gallery</Text>
              <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>
                {room > 1 ? 'Pick photos' : 'Pick photo'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.pickBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
              onPress={handleDocument}
              activeOpacity={0.7}
            >
              <Text style={styles.pickBtnIcon}>📄</Text>
              <Text style={[styles.pickBtnText, { color: colors.text }]}>PDF Bill</Text>
              <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>
                {room > 1 ? 'Pick files' : 'Document'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.pickBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
              onPress={() => setRecording(true)}
              activeOpacity={0.7}
              accessibilityLabel="Record a voice note"
            >
              <Text style={styles.pickBtnIcon}>🎤</Text>
              <Text style={[styles.pickBtnText, { color: colors.text }]}>Voice</Text>
              <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>Record note</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : (
        <Text style={[styles.fullText, { color: colors.textSecondary }]}>
          {MAX_BILL_FILES} files is the most one entry can keep. Remove one to add another.
        </Text>
      )}

      {recording ? (
        <VoiceNoteRecorder
          onClose={() => setRecording(false)}
          onSave={(note) => {
            setRecording(false);
            onAttachmentsChange([...attachments, note].slice(0, MAX_BILL_FILES));
          }}
        />
      ) : null}
    </View>
  );
}

/** One file in the entry form: thumbnail / PDF icon, name and size; tap to check it, ✕ to remove */
function AttachedFileRow({
  attachment: rawAttachment,
  onRemove,
  colors,
}: {
  attachment: BillAttachment;
  onRemove: () => void;
  colors: any;
}) {
  // A saved bill only carries a reference; download the file to show its thumbnail
  const { attachment, loading, failed } = useResolvedAttachment(rawAttachment);
  const [fullscreenVisible, setFullscreenVisible] = useState(false);
  if (!attachment) return null;

  const ready = !!attachment.data;
  const isPdf = attachment.type === 'pdf';

  if (attachment.type === 'audio') {
    return (
      <View style={[styles.attachedCard, styles.voiceCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <View style={styles.voiceHeader}>
          <Text style={styles.voiceIcon}>🎤</Text>
          <View style={styles.voiceDetails}>
            <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
              Voice note
            </Text>
            <Text style={[styles.fileSizeText, { color: failed ? '#DC2626' : colors.textSecondary }]}>
              {failed
                ? 'Could not load. Check the internet.'
                : [formatDuration(attachment.durationSec), formatFileSize(attachment.size)].filter(Boolean).join(' • ')}
            </Text>
          </View>
          <TouchableOpacity onPress={onRemove} style={styles.removeBtn} accessibilityLabel="Remove voice note">
            <Text style={styles.removeBtnText}>✕</Text>
          </TouchableOpacity>
        </View>
        {ready && attachment.data ? (
          <SavedVoiceNotePlayer
            data={attachment.data}
            mimeType={attachment.mimeType}
            noteKey={attachment.attachmentId ?? `${attachment.name}_${attachment.size ?? 0}`}
            durationSec={attachment.durationSec}
            colors={colors}
          />
        ) : loading ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : null}
      </View>
    );
  }

  const open = () => {
    if (!ready) return;
    if (isPdf) previewBillPdf(attachment);
    else setFullscreenVisible(true);
  };

  return (
    <View style={[styles.attachedCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <TouchableOpacity style={styles.attachedRow} onPress={open} activeOpacity={0.8} disabled={!ready}>
        {!isPdf && ready ? (
          <Image source={{ uri: attachment.data }} style={styles.thumbnail} resizeMode="cover" />
        ) : (
          <View style={[styles.pdfIconBox, { backgroundColor: isPdf ? '#FEE2E2' : colors.surfaceSecondary }]}>
            {loading ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Text style={styles.pdfIconText}>{isPdf ? '📄 PDF' : '📷'}</Text>
            )}
          </View>
        )}
        <View style={styles.attachedDetails}>
          <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
            {attachment.name}
          </Text>
          <Text style={[styles.fileSizeText, { color: colors.textSecondary }]}>
            {[isPdf ? 'PDF' : 'Photo', formatFileSize(attachment.size)].filter(Boolean).join(' • ')}
          </Text>
          <Text style={[styles.tapHint, { color: failed ? '#DC2626' : colors.primary }]}>
            {loading
              ? 'Loading saved bill...'
              : failed
                ? 'Could not load. Check the internet.'
                : isPdf
                  ? '👁️ Tap to view the PDF'
                  : '🔍 Tap to see the full photo'}
          </Text>
        </View>
      </TouchableOpacity>
      <TouchableOpacity onPress={onRemove} style={styles.removeBtn} accessibilityLabel={`Remove ${attachment.name}`}>
        <Text style={styles.removeBtnText}>✕</Text>
      </TouchableOpacity>

      {!isPdf && ready ? (
        <BillFullscreenModal
          visible={fullscreenVisible}
          attachment={attachment}
          onClose={() => setFullscreenVisible(false)}
        />
      ) : null}
    </View>
  );
}

/** Every file of an entry in its details, one under the other ("Bill / proof 2 of 3") */
export function BillAttachmentsViewer({
  attachments,
  colors,
  isDark,
}: {
  attachments: BillAttachment[];
  colors: any;
  isDark: boolean;
}) {
  return (
    <>
      {attachments.map((attachment, index) => (
        <BillAttachmentViewer
          key={attachment.attachmentId ?? `file-${index}`}
          attachment={attachment}
          colors={colors}
          isDark={isDark}
          title={attachments.length > 1 ? `📎 BILL / PROOF ${index + 1} OF ${attachments.length}` : undefined}
        />
      ))}
    </>
  );
}

interface BillAttachmentViewerProps {
  attachment: BillAttachment | null | undefined;
  colors: any;
  isDark: boolean;
  /** Heading above the file (default: attached bill / verification proof) */
  title?: string;
}

export function BillAttachmentViewer({
  attachment: rawAttachment,
  colors,
  isDark,
  title = '📎 ATTACHED BILL / VERIFICATION PROOF',
}: BillAttachmentViewerProps) {
  const [fullscreenVisible, setFullscreenVisible] = useState(false);
  // Bills are stored separately from transactions; download this one only now that it's opened
  const { attachment, loading, failed } = useResolvedAttachment(rawAttachment);

  if (!attachment) {
    return null;
  }

  if (loading || failed || !attachment.data) {
    return (
      <View style={[styles.viewerContainer, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border }]}>
        <View style={styles.viewerHeader}>
          <Text style={[styles.viewerTitle, { color: colors.primary }]}>{title}</Text>
        </View>
        <View style={styles.loadingBox}>
          {loading ? <ActivityIndicator size="small" color={colors.primary} /> : null}
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            {loading ? 'Loading bill...' : 'Could not load this bill. Check your internet and reopen.'}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.viewerContainer, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border }]}>
      <View style={styles.viewerHeader}>
        <Text style={[styles.viewerTitle, { color: colors.primary }]}>{title}</Text>
        <Text style={[styles.viewerSize, { color: colors.textSecondary }]}>
          {formatFileSize(attachment.size)}
        </Text>
      </View>

      {attachment.type === 'audio' ? (
        <View style={styles.viewerPdfContent}>
          <Text style={[styles.fileName, { color: colors.text }]}>🎤 Voice note</Text>
          <SavedVoiceNotePlayer
            data={attachment.data}
            mimeType={attachment.mimeType}
            noteKey={attachment.attachmentId ?? attachment.name}
            durationSec={attachment.durationSec}
            colors={colors}
          />
          <TouchableOpacity
            style={[styles.viewerBtn, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border, borderWidth: 1 }]}
            onPress={() => openOrShareBillAttachment(attachment)}
          >
            <Text style={[styles.viewerBtnText, { color: colors.text }]}>📤 Share voice note</Text>
          </TouchableOpacity>
        </View>
      ) : attachment.type === 'image' ? (
        <View style={styles.viewerImageContent}>
          <TouchableOpacity
            onPress={() => setFullscreenVisible(true)}
            activeOpacity={0.85}
            style={[styles.imagePreviewWrapper, { borderColor: colors.border }]}
          >
            <Image source={{ uri: attachment.data }} style={styles.viewerImage} resizeMode="cover" />
            <View style={styles.imageOverlay}>
              <Text style={styles.imageOverlayText}>🔍 Tap to View Fullscreen / Zoom</Text>
            </View>
          </TouchableOpacity>

          <View style={styles.viewerActionsRow}>
            <TouchableOpacity
              style={[styles.viewerBtn, { backgroundColor: colors.primary }]}
              onPress={() => setFullscreenVisible(true)}
            >
              <Text style={styles.viewerBtnText}>👁️ View Fullscreen</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.viewerBtn, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border, borderWidth: 1 }]}
              onPress={() => openOrShareBillAttachment(attachment)}
            >
              <Text style={[styles.viewerBtnText, { color: colors.text }]}>📤 Share / Export</Text>
            </TouchableOpacity>
          </View>

          <BillFullscreenModal
            visible={fullscreenVisible}
            attachment={attachment}
            onClose={() => setFullscreenVisible(false)}
          />
        </View>
      ) : (
        <View style={styles.viewerPdfContent}>
          <View style={styles.pdfInfoRow}>
            <View style={[styles.pdfIconBox, { backgroundColor: '#FEE2E2', width: 44, height: 44 }]}>
              <Text style={[styles.pdfIconText, { fontSize: 13 }]}>📄 PDF</Text>
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[styles.fileName, { color: colors.text, fontSize: 14 }]} numberOfLines={2}>
                {attachment.name}
              </Text>
              <Text style={[styles.fileSizeText, { color: colors.textSecondary }]}>
                {formatFileSize(attachment.size) || 'PDF Document'} &bull; Ready for verification
              </Text>
            </View>
          </View>

          <View style={styles.viewerActionsRow}>
            <TouchableOpacity
              style={[styles.viewerBtn, { backgroundColor: colors.primary, flex: 1.2 }]}
              onPress={() => previewBillPdf(attachment)}
            >
              <Text style={styles.viewerBtnText}>👁️ View & Verify PDF</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.viewerBtn, { backgroundColor: colors.surfaceSecondary, borderColor: colors.border, borderWidth: 1, flex: 1 }]}
              onPress={() => openOrShareBillAttachment(attachment)}
            >
              <Text style={[styles.viewerBtnText, { color: colors.text }]}>📤 Share</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

interface BillFullscreenModalProps {
  visible: boolean;
  attachment: BillAttachment | null;
  onClose: () => void;
}

/**
 * A bill photo on the whole screen: Close / Share at the top (below the phone's status bar and
 * camera notch), the photo below — pinch to zoom, drag when zoomed, double-tap to zoom in / out.
 */
export function BillFullscreenModal({ visible, attachment, onClose }: BillFullscreenModalProps) {
  const insets = useSafeAreaInsets();
  if (!attachment || attachment.type !== 'image') return null;

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <GestureHandlerRootView style={[styles.fullscreenContainer, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {/* Top Bar */}
        <View style={styles.fullscreenTopBar}>
          <TouchableOpacity onPress={onClose} style={styles.fullscreenCloseBtn}>
            <Text style={styles.fullscreenCloseText}>✕ Close</Text>
          </TouchableOpacity>
          <View style={{ flex: 1, marginHorizontal: 12 }}>
            <Text style={styles.fullscreenTitle} numberOfLines={1}>
              {attachment.name}
            </Text>
            <Text style={styles.fullscreenSub}>{formatFileSize(attachment.size) || 'Bill Photo'}</Text>
          </View>
          <TouchableOpacity
            onPress={() => openOrShareBillAttachment(attachment)}
            style={styles.fullscreenShareBtn}
          >
            <Text style={styles.fullscreenShareText}>📤 Share</Text>
          </TouchableOpacity>
        </View>

        {/* The photo: pinch / double-tap to zoom (a new photo starts unzoomed) */}
        <ZoomableImage key={attachment.data} uri={attachment.data || ''} />
        <Text style={styles.fullscreenHint}>Pinch or double-tap to zoom</Text>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  subtitle: {
    fontSize: 11,
    marginTop: 2,
  },
  removeBtn: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  removeBtnText: {
    color: '#DC2626',
    fontSize: 11,
    fontWeight: '700',
  },
  buttonsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  pickBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickBtnIcon: {
    fontSize: 22,
    marginBottom: 4,
  },
  pickBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  pickBtnSub: {
    fontSize: 10,
    marginTop: 2,
  },
  loadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
  },
  attachedCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  attachedRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  voiceCard: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 10,
  },
  voiceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  voiceIcon: {
    fontSize: 24,
  },
  voiceDetails: {
    flex: 1,
    marginLeft: 10,
  },
  addMoreLabel: {
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 6,
    marginTop: 2,
  },
  fullText: {
    fontSize: 11,
    textAlign: 'center',
    paddingVertical: 6,
  },
  thumbnail: {
    width: 60,
    height: 60,
    borderRadius: 8,
    backgroundColor: '#000',
  },
  attachedDetails: {
    flex: 1,
    marginLeft: 12,
  },
  fileSizeText: {
    fontSize: 11,
  },
  fileName: {
    fontSize: 13,
    fontWeight: '600',
  },
  tapHint: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 3,
  },
  pdfIconBox: {
    width: 50,
    height: 50,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pdfIconText: {
    color: '#DC2626',
    fontWeight: '800',
    fontSize: 11,
  },
  viewerContainer: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginTop: 12,
    marginBottom: 8,
  },
  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  viewerTitle: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  viewerSize: {
    fontSize: 11,
  },
  viewerImageContent: {
    gap: 10,
  },
  imagePreviewWrapper: {
    height: 180,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    position: 'relative',
    backgroundColor: '#000',
  },
  viewerImage: {
    width: '100%',
    height: '100%',
  },
  imageOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingVertical: 6,
    alignItems: 'center',
  },
  imageOverlayText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '600',
  },
  viewerActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  viewerBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerBtnText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
  viewerPdfContent: {
    gap: 12,
  },
  pdfInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  fullscreenContainer: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  fullscreenTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#1E293B',
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  fullscreenCloseBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    backgroundColor: '#334155',
    borderRadius: 6,
  },
  fullscreenCloseText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  fullscreenTitle: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  fullscreenSub: {
    color: '#94A3B8',
    fontSize: 11,
  },
  fullscreenShareBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: '#0E5E5A',
    borderRadius: 6,
  },
  fullscreenShareText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  fullscreenHint: {
    color: '#94A3B8',
    fontSize: 11.5,
    textAlign: 'center',
    paddingVertical: 6,
  },
});
