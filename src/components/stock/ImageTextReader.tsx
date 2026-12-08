import { useEffect, useEffectEvent, useRef, type ComponentType, type Ref } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent } from 'react-native-webview';
import { READ_IMAGE_TEXT_JS, TESSERACT_URL } from '../../utils/ocrSource';
import type { PdfTextResult } from '../../utils/pdfTextSource';

// react-native-webview 14's combined prop types collapse to `never` with this React Native
// version's types, so the props used here are declared explicitly (same component).
type ReaderHandle = { injectJavaScript: (script: string) => void };
type ReaderWebViewProps = {
  ref?: Ref<ReaderHandle>;
  source: { html: string; baseUrl: string };
  style?: StyleProp<ViewStyle>;
  onMessage: (event: WebViewMessageEvent) => void;
  onError: () => void;
  originWhitelist: string[];
  javaScriptEnabled: boolean;
};
const WebView = RNWebView as unknown as ComponentType<ReaderWebViewProps>;

/** The first time, Tesseract and its English data (a few MB) are downloaded */
const READ_TIMEOUT_MS = 150000;

const HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
function send(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
${READ_IMAGE_TEXT_JS}
window.readImage = async function (dataUrl, psm, wantSmall) {
  if (wantSmall) {
    try { send({ small: await smallImageCopy(dataUrl) }); } catch (e) {}
  }
  readImageText(dataUrl, psm).then(
    function (pages) { send({ pages: pages, psm: psm }); },
    function (error) { send({ error: String((error && error.message) || error) }); }
  );
};
</script>
<script src="${TESSERACT_URL}" onload="send({ ready: true })" onerror="send({ error: 'NO_TESSERACT' })"></script>
</body></html>`;

interface Props {
  /** The photo: data:image/jpeg;base64,… */
  dataUrl: string;
  /**
   * Called with each reading (page mode '6' first). Return true to read the photo once more in
   * page mode '11' (the first reading did not add up); the second reading is passed the same way.
   */
  onReading: (result: PdfTextResult, psm: string) => boolean;
  /** Wanted when the photo is too big to keep: a smaller copy (JPEG) to attach to the entry */
  onSmallCopy?: (dataUrl: string) => void;
}

/** Reads the words of a photo of a bill with Tesseract in a hidden web view. */
export function ImageTextReader({ dataUrl, onReading, onSmallCopy }: Props) {
  const webView = useRef<ReaderHandle>(null);
  const finished = useRef(false);
  const report = (result: PdfTextResult, psm: string) => {
    if (finished.current) return;
    const again = !result.error && psm === '6' && onReading(result, psm);
    if (again) webView.current?.injectJavaScript(`window.readImage(${JSON.stringify(dataUrl)}, '11'); true;`);
    else finished.current = true;
  };
  const timedOut = useEffectEvent(() => {
    if (finished.current) return;
    finished.current = true;
    onReading({ error: 'TIMEOUT' }, '');
  });

  useEffect(() => {
    const timer = setTimeout(() => timedOut(), READ_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  const onMessage = (event: WebViewMessageEvent) => {
    let message: { ready?: boolean; small?: string; pages?: PdfTextResult['pages']; psm?: string; error?: string };
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (message.ready) {
      webView.current?.injectJavaScript(`window.readImage(${JSON.stringify(dataUrl)}, '6', ${onSmallCopy ? 'true' : 'false'}); true;`);
    } else if (message.small) onSmallCopy?.(message.small);
    else if (message.pages) report({ pages: message.pages }, message.psm || '6');
    else if (message.error) {
      if (finished.current) return;
      finished.current = true;
      onReading({ error: message.error }, '');
    }
  };

  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: 2, height: 2, opacity: 0 }}>
      <WebView
        ref={webView}
        source={{ html: HTML, baseUrl: 'https://localhost/' }}
        style={{ width: 2, height: 2 }}
        onMessage={onMessage}
        onError={() => {
          if (finished.current) return;
          finished.current = true;
          onReading({ error: 'NO_TESSERACT' }, '');
        }}
        originWhitelist={['*']}
        javaScriptEnabled
      />
    </View>
  );
}
