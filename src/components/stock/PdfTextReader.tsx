import { useEffect, useEffectEvent, useRef, type ComponentType, type Ref } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent } from 'react-native-webview';
import { EXTRACT_PDF_TEXT_JS, PDFJS_URL, type PdfTextResult } from '../../utils/pdfTextSource';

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

const READ_TIMEOUT_MS = 45000;

const HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
function send(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
${EXTRACT_PDF_TEXT_JS}
window.readPdf = function (base64) {
  extractPdfText(base64).then(
    function (pages) { send({ pages: pages }); },
    function (error) { send({ error: String((error && error.message) || error) }); }
  );
};
</script>
<script src="${PDFJS_URL}" onload="send({ ready: true })" onerror="send({ error: 'NO_PDFJS' })"></script>
</body></html>`;

interface Props {
  /** The PDF, base64 (without the data: prefix) */
  base64: string;
  onDone: (result: PdfTextResult) => void;
}

/** Reads the text of a PDF in a hidden web view with pdf.js; calls onDone once. */
export function PdfTextReader({ base64, onDone }: Props) {
  const webView = useRef<ReaderHandle>(null);
  const finished = useRef(false);
  const finish = (result: PdfTextResult) => {
    if (finished.current) return;
    finished.current = true;
    onDone(result);
  };
  const timedOut = useEffectEvent(() => finish({ error: 'TIMEOUT' }));

  useEffect(() => {
    const timer = setTimeout(() => timedOut(), READ_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  const onMessage = (event: WebViewMessageEvent) => {
    let message: { ready?: boolean; pages?: PdfTextResult['pages']; error?: string };
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (message.ready) webView.current?.injectJavaScript(`window.readPdf(${JSON.stringify(base64)}); true;`);
    else if (message.pages) finish({ pages: message.pages });
    else if (message.error) finish({ error: message.error });
  };

  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: 2, height: 2, opacity: 0 }}>
      <WebView
        ref={webView}
        source={{ html: HTML, baseUrl: 'https://localhost/' }}
        style={{ width: 2, height: 2 }}
        onMessage={onMessage}
        onError={() => finish({ error: 'NO_PDFJS' })}
        originWhitelist={['*']}
        javaScriptEnabled
      />
    </View>
  );
}
