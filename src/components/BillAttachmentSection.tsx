import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  Modal,
  ScrollView,
  SafeAreaView,
  Platform,
} from 'react-native';
import {
  BillAttachment,
  formatFileSize,
  pickBillFromCamera,
  pickBillFromLibrary,
  pickBillFromDocument,
  openOrShareBillAttachment,
  previewBillPdf,
} from '../utils/billAttachment';
import { useResolvedAttachment } from '../utils/attachments';

interface BillAttachmentPickerProps {
  attachment: BillAttachment | null;
  onAttachmentChange: (attachment: BillAttachment | null) => void;
  colors: any;
  isDark: boolean;
}

export function BillAttachmentPicker({
  attachment: rawAttachment,
  onAttachmentChange,
  colors,
  isDark,
}: BillAttachmentPickerProps) {
  const [loading, setLoading] = useState(false);
  // A saved bill only carries a reference; download the file to show its thumbnail
  const { attachment, loading: downloading } = useResolvedAttachment(rawAttachment);
  const [fullscreenVisible, setFullscreenVisible] = useState(false);

  const handleCamera = async () => {
    setLoading(true);
    try {
      const result = await pickBillFromCamera();
      if (result) onAttachmentChange(result);
    } finally {
      setLoading(false);
    }
  };

  const handleGallery = async () => {
    setLoading(true);
    try {
      const result = await pickBillFromLibrary();
      if (result) onAttachmentChange(result);
    } finally {
      setLoading(false);
    }
  };

  const handleDocument = async () => {
    setLoading(true);
    try {
      const result = await pickBillFromDocument();
      if (result) onAttachmentChange(result);
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = () => {
    onAttachmentChange(null);
  };

  return (
    <View style={[styles.container, { borderColor: colors.border, backgroundColor: isDark ? '#1E293B' : '#F8FAFC' }]}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text }]}>📎 Bill / Receipt Proof</Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            Optional &bull; Snap photo, choose from gallery, or attach PDF
          </Text>
        </View>
        {attachment && (
          <TouchableOpacity onPress={handleRemove} style={styles.removeBtn}>
            <Text style={styles.removeBtnText}>✕ Remove</Text>
          </TouchableOpacity>
        )}
      </View>

      {loading || downloading ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            {downloading ? 'Loading saved bill...' : 'Processing bill file...'}
          </Text>
        </View>
      ) : attachment ? (
        <View style={[styles.attachedCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          {attachment.type === 'image' ? (
            <TouchableOpacity
              style={styles.attachedImageRow}
              onPress={() => setFullscreenVisible(true)}
              activeOpacity={0.8}
            >
              <Image source={{ uri: attachment.data }} style={styles.thumbnail} resizeMode="cover" />
              <View style={styles.attachedDetails}>
                <View style={styles.badgeRow}>
                  <View style={[styles.typeBadge, { backgroundColor: '#DCFCE7' }]}>
                    <Text style={[styles.typeBadgeText, { color: '#15803D' }]}>📷 Photo Attached</Text>
                  </View>
                  {attachment.size ? (
                    <Text style={[styles.fileSizeText, { color: colors.textSecondary }]}>
                      {formatFileSize(attachment.size)}
                    </Text>
                  ) : null}
                </View>
                <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                  {attachment.name}
                </Text>
                <Text style={[styles.tapHint, { color: colors.primary }]}>🔍 Tap to preview full photo</Text>
              </View>
            </TouchableOpacity>
          ) : (
            <View style={styles.attachedDocRow}>
              <View style={[styles.pdfIconBox, { backgroundColor: '#FEE2E2' }]}>
                <Text style={styles.pdfIconText}>📄 PDF</Text>
              </View>
              <View style={styles.attachedDetails}>
                <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                  {attachment.name}
                </Text>
                <Text style={[styles.fileSizeText, { color: colors.textSecondary }]}>
                  {formatFileSize(attachment.size) || 'PDF Document'}
                </Text>
                <TouchableOpacity
                  style={[styles.smallActionBtn, { backgroundColor: colors.primary }]}
                  onPress={() => previewBillPdf(attachment)}
                >
                  <Text style={styles.smallActionBtnText}>👁️ View / Verify PDF</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Fullscreen Modal if image */}
          {attachment.type === 'image' && (
            <BillFullscreenModal
              visible={fullscreenVisible}
              attachment={attachment}
              onClose={() => setFullscreenVisible(false)}
            />
          )}
        </View>
      ) : (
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
            <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>Pick photo</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.pickBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
            onPress={handleDocument}
            activeOpacity={0.7}
          >
            <Text style={styles.pickBtnIcon}>📄</Text>
            <Text style={[styles.pickBtnText, { color: colors.text }]}>PDF Bill</Text>
            <Text style={[styles.pickBtnSub, { color: colors.textSecondary }]}>Document</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

interface BillAttachmentViewerProps {
  attachment: BillAttachment | null | undefined;
  colors: any;
  isDark: boolean;
}

export function BillAttachmentViewer({ attachment: rawAttachment, colors, isDark }: BillAttachmentViewerProps) {
  const [fullscreenVisible, setFullscreenVisible] = useState(false);
  // Bills are stored separately from transactions; download this one only now that it's opened
  const { attachment, loading, failed } = useResolvedAttachment(rawAttachment);

  if (!attachment) {
    return null;
  }

  if (loading || failed || !attachment.data) {
    return (
      <View style={[styles.viewerContainer, { backgroundColor: isDark ? '#1E293B' : '#F1F5F9', borderColor: colors.border }]}>
        <View style={styles.viewerHeader}>
          <Text style={[styles.viewerTitle, { color: colors.primary }]}>📎 ATTACHED BILL / VERIFICATION PROOF</Text>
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
    <View style={[styles.viewerContainer, { backgroundColor: isDark ? '#1E293B' : '#F1F5F9', borderColor: colors.border }]}>
      <View style={styles.viewerHeader}>
        <Text style={[styles.viewerTitle, { color: colors.primary }]}>📎 ATTACHED BILL / VERIFICATION PROOF</Text>
        <Text style={[styles.viewerSize, { color: colors.textSecondary }]}>
          {formatFileSize(attachment.size)}
        </Text>
      </View>

      {attachment.type === 'image' ? (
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

export function BillFullscreenModal({ visible, attachment, onClose }: BillFullscreenModalProps) {
  if (!attachment || attachment.type !== 'image') return null;

  return (
    <Modal visible={visible} transparent={false} animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={styles.fullscreenContainer}>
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

        {/* Scrollable / Zoomable Image View */}
        <ScrollView
          style={styles.fullscreenScroll}
          contentContainerStyle={styles.fullscreenScrollContent}
          maximumZoomScale={4}
          minimumZoomScale={1}
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          centerContent={true}
        >
          <Image
            source={{ uri: attachment.data }}
            style={styles.fullscreenImage}
            resizeMode="contain"
          />
        </ScrollView>
      </SafeAreaView>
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
  },
  attachedImageRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  typeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  typeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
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
  attachedDocRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
  smallActionBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    marginTop: 6,
  },
  smallActionBtnText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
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
    backgroundColor: '#2563EB',
    borderRadius: 6,
  },
  fullscreenShareText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  fullscreenScroll: {
    flex: 1,
  },
  fullscreenScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  fullscreenImage: {
    width: Platform.OS === 'web' ? '100vw' : '100%',
    height: Platform.OS === 'web' ? '85vh' : '100%',
    minHeight: 400,
  },
});
