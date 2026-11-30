import type { Href } from 'expo-router';

/** The GST invoice website (invoice-web/ in this repo, deployed to Firebase Hosting). */
export const GST_INVOICE_SITE = 'https://omni-project-1.web.app/';
const SITE_HOSTS = ['omni-project-1.web.app', 'omni-project-1.firebaseapp.com'];

/** Website address; `app=1` marks it as opened from the app, `customer` preselects that customer. */
export function gstInvoiceUrl(customerId?: string): string {
  return `${GST_INVOICE_SITE}?app=1${customerId ? `&customer=${encodeURIComponent(customerId)}` : ''}`;
}

export function isGstInvoiceSiteUrl(url?: string): boolean {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(url || '')?.[1]?.toLowerCase();
  return !!host && SITE_HOSTS.includes(host);
}

/** In-app screen with the GST invoice website, optionally for one customer. */
export function gstInvoiceHref(customerId?: string): Href {
  return (customerId ? `/gst-invoice?customer=${encodeURIComponent(customerId)}` : '/gst-invoice') as Href;
}
