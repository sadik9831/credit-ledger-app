import { useLocalSearchParams } from 'expo-router';
import { GstInvoiceWebView } from '../../components/GstInvoiceWebView';

/** GST invoice website inside the app (opened from the menu or a customer's page). */
export default function GstInvoiceScreen() {
  const { customer } = useLocalSearchParams<{ customer?: string }>();
  return <GstInvoiceWebView customerId={typeof customer === 'string' && customer ? customer : undefined} />;
}
