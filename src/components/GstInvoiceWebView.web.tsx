/**
 * Website version of the app: the GST invoice website is shown in a frame (downloads work
 * normally in a browser), with a link to open it in its own tab.
 */
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { gstInvoiceUrl } from '../utils/gstInvoice';

export function GstInvoiceWebView({ customerId }: { customerId?: string }) {
  const { colors } = useTheme();
  const url = gstInvoiceUrl(customerId);
  return (
    <View style={styles.container}>
      <Text style={[styles.bar, { color: colors.textSecondary, backgroundColor: colors.surfaceSecondary }]}>
        GST Invoice ·{' '}
        <Text style={{ color: colors.primary, textDecorationLine: 'underline' }} onPress={() => window.open(url, '_blank')}>
          open in a new tab
        </Text>
      </Text>
      <iframe src={url} title="GST Invoice" style={{ border: 'none', width: '100%', flex: 1 }} allow="camera" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  bar: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    fontSize: 13,
  },
});
