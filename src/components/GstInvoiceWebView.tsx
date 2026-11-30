/**
 * The GST invoice website (invoice-web/, on Firebase Hosting) shown inside the app.
 *
 * The website saves invoices straight into the same Firebase database, so every invoice also
 * appears in the customer's ledger. Inside the app the website sends its PDF here
 * (window.ReactNativeWebView.postMessage) and it opens in the share menu (WhatsApp, etc.).
 */
import { useCallback, useRef, useState, type ComponentType, type ReactElement, type Ref } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import * as Sharing from 'expo-sharing';
import { useFocusEffect } from 'expo-router';
import { useTheme } from '../context/ThemeContext';
import { gstInvoiceUrl, isGstInvoiceSiteUrl } from '../utils/gstInvoice';

// react-native-webview 14's combined iOS/Android/Windows prop types collapse to `never` with this
// React Native version's types, so the props used here are declared explicitly (same component).
type WebViewHandle = { goBack: () => void; reload: () => void };
type GstWebViewProps = {
  ref?: Ref<WebViewHandle>;
  source: { uri: string };
  style?: StyleProp<ViewStyle>;
  onMessage: (event: WebViewMessageEvent) => void;
  onShouldStartLoadWithRequest: (request: ShouldStartLoadRequest) => boolean;
  onNavigationStateChange: (state: WebViewNavigation) => void;
  onError: () => void;
  javaScriptEnabled: boolean;
  domStorageEnabled: boolean;
  startInLoadingState: boolean;
  renderLoading: () => ReactElement;
};
const WebView = RNWebView as unknown as ComponentType<GstWebViewProps>;

/** Saves the PDF the website made and opens the share menu. */
async function sharePdf(dataUrl: string, fileName: string) {
  const legacyFs = await import('expo-file-system/legacy');
  const base64 = dataUrl.includes('base64,') ? dataUrl.split('base64,')[1] : dataUrl;
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_');
  const uri = `${legacyFs.cacheDirectory}${/\.pdf$/i.test(safeName) ? safeName : `${safeName}.pdf`}`;
  await legacyFs.writeAsStringAsync(uri, base64, { encoding: legacyFs.EncodingType.Base64 });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: fileName });
  } else {
    Alert.alert('Saved', 'Sharing is not available on this device.');
  }
}

export function GstInvoiceWebView({ customerId }: { customerId?: string }) {
  const { colors } = useTheme();
  const webViewRef = useRef<WebViewHandle>(null);
  const canGoBackRef = useRef(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const url = gstInvoiceUrl(customerId);

  // Android back button: go back inside the website first
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (canGoBackRef.current && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        }
        return false;
      });
      return () => subscription.remove();
    }, [])
  );

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    if (!isGstInvoiceSiteUrl(event.nativeEvent.url)) return; // only our own website
    let message: { type?: string; fileName?: string; dataUrl?: string };
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (message.type === 'pdf' && typeof message.dataUrl === 'string') {
      sharePdf(message.dataUrl, message.fileName || 'Invoice.pdf').catch((error) => {
        console.error('Sharing the invoice PDF failed:', error);
        Alert.alert('Could not share the PDF', error instanceof Error ? error.message : String(error));
      });
    }
  }, []);

  // Stay on the invoice website; any other link opens in the phone's browser
  const onShouldStartLoadWithRequest = useCallback((request: ShouldStartLoadRequest) => {
    if (!/^https?:/i.test(request.url) || isGstInvoiceSiteUrl(request.url)) return true;
    if (request.isTopFrame === false) return true; // frames used by the login
    Linking.openURL(request.url).catch(() => {});
    return false;
  }, []);

  if (failed) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Text style={styles.bigIcon}>📴</Text>
        <Text style={[styles.title, { color: colors.text }]}>GST Invoice needs internet</Text>
        <Text style={[styles.body, { color: colors.textSecondary }]}>
          {'Check the internet connection and tap Retry.\n' +
            "Without internet you can still make a simple bill with '🧾 New Invoice' on the customer's page."}
        </Text>
        <TouchableOpacity
          style={[styles.retryBtn, { backgroundColor: colors.primary }]}
          onPress={() => {
            setFailed(false);
            setReloadKey((k) => k + 1);
          }}
        >
          <Text style={styles.retryText}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <WebView
      key={`${url}#${reloadKey}`}
      ref={webViewRef}
      source={{ uri: url }}
      style={{ backgroundColor: colors.background }}
      onMessage={onMessage}
      onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
      onNavigationStateChange={(state: WebViewNavigation) => {
        canGoBackRef.current = state.canGoBack;
      }}
      onError={() => setFailed(true)}
      javaScriptEnabled
      domStorageEnabled
      startInLoadingState
      renderLoading={() => (
        <View style={[styles.loading, { backgroundColor: colors.background }]}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.body, { color: colors.textSecondary }]}>Opening GST Invoice...</Text>
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  loading: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigIcon: {
    fontSize: 48,
    marginBottom: 12,
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    marginTop: 8,
  },
  retryBtn: {
    marginTop: 20,
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 8,
  },
  retryText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 16,
  },
});
