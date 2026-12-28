import { useMemo, useRef, type ComponentType, type Ref } from 'react';
import { View, type ViewStyle } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent } from 'react-native-webview';
import type { FrameProps, ReaderMessage } from '../../utils/billReaderPage';

// The WebView 14 combined platform props resolve to never with this RN version.
type Handle = { injectJavaScript: (script: string) => void };
const WebView = RNWebView as unknown as ComponentType<{
  ref?: Ref<Handle>;
  source: { html: string; baseUrl: string };
  style: ViewStyle;
  onMessage: (event: WebViewMessageEvent) => void;
  onLoad: () => void;
  onError: () => void;
  onRenderProcessGone: () => void;
  onContentProcessDidTerminate: () => void;
  originWhitelist: string[];
  javaScriptEnabled: boolean;
}>;

export function BillReaderFrame({ html, data, wantSmall, onMessage }: FrameProps) {
  const ref = useRef<Handle>(null);
  const started = useRef(false);
  const source = useMemo(() => ({ html, baseUrl: 'https://localhost/' }), [html]);
  const failed = () => { onMessage({ error: 'READER_FAILED' }); };
  const start = () => {
    if (started.current || !ref.current) return;
    started.current = true;
    ref.current.injectJavaScript(`window.readBill(${JSON.stringify(data)}, ${wantSmall}, 1); true;`);
  };
  const receive = (event: WebViewMessageEvent) => {
    let message: ReaderMessage;
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      failed();
      return;
    }
    if (onMessage(message)) {
      // The WebView keeps the prepared canvas, so the second pass needs no photo transfer.
      ref.current?.injectJavaScript("window.readBill('', false, 2); true;");
    }
  };
  return (
    <View pointerEvents="none" style={{ position: 'absolute', width: 2, height: 2, opacity: 0 }}>
      <WebView
        ref={ref}
        source={source}
        style={{ width: 2, height: 2 }}
        onLoad={start}
        onMessage={receive}
        onError={failed}
        onRenderProcessGone={failed}
        onContentProcessDidTerminate={failed}
        originWhitelist={['*']}
        javaScriptEnabled
      />
    </View>
  );
}
