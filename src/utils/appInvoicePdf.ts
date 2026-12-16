/**
 * The PDF of an invoice made with New Invoice in the app (not the GST invoice website, whose bills
 * keep their own PDF). Made when the bill is saved ("Save & Share"), and again any time later
 * from the bill in the customer's ledger ("Share invoice PDF").
 */
import * as Print from 'expo-print';
import { Platform } from 'react-native';
import type { BusinessProfile } from '../context/BusinessContext';
import { formatDate, parseDateInput } from './dateFilters';
import { shareNamedPdf } from './pdfExport';
import { formatIndianAmount } from './textFormatting';

export interface AppInvoiceLine {
  name: string;
  quantity: number;
  /** Per piece, before GST */
  price: number;
  total: number;
  /** "Can" for a line billed by the pack */
  unitLabel?: string;
}

export interface AppInvoice {
  invoiceNo: string;
  /** The invoice date (a Date, or "DD/MM/YYYY" as saved) */
  date: Date | string;
  customerName: string;
  customerPhone?: string;
  lines: AppInvoiceLine[];
  subtotal: number;
  discount: number;
  tax: number;
  taxRate: number;
  grandTotal: number;
  /** Prices were typed with GST inside (MRP) */
  pricesIncludeTax?: boolean;
}

/** Text put into the page as text, not as HTML (names may have < > & in them). */
const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n: number) => `₹${formatIndianAmount(Number(n) || 0)}`;

/** A saved New Invoice bill (a ledger credit with invoiceNo and items) as an AppInvoice. */
export function appInvoiceFromTransaction(tx: any): AppInvoice {
  const lines: AppInvoiceLine[] = (Array.isArray(tx.items) ? tx.items : []).map((it: any) => {
    const quantity = Number(it.quantity) || 0;
    const price = Number(it.price) || 0;
    return {
      name: String(it.name || ''),
      quantity,
      price,
      total: it.total !== undefined ? Number(it.total) || 0 : quantity * price,
      ...(it.unitLabel && Number(it.perUnit) > 0 ? { unitLabel: String(it.unitLabel) } : {}),
    };
  });
  const subtotal = Number(tx.subtotal) || lines.reduce((sum, l) => sum + l.total, 0);
  return {
    invoiceNo: String(tx.invoiceNo || ''),
    date: (tx.invoiceDate && parseDateInput(String(tx.invoiceDate))) || tx.date,
    // The name on the bill (for a linked billing name, the company), not the ledger account
    customerName: String(tx.customerName || tx.billedToName || ''),
    customerPhone: tx.customerPhone ? String(tx.customerPhone) : '',
    lines,
    subtotal,
    discount: Number(tx.discount) || 0,
    tax: Number(tx.tax) || 0,
    taxRate: Number(tx.taxPercent) || 0,
    grandTotal: Number(tx.grandTotal) || Number(tx.amount) || 0,
    pricesIncludeTax: !!tx.pricesIncludeTax,
  };
}

export function appInvoiceHtml(inv: AppInvoice, profile: BusinessProfile): string {
  const taxable = inv.subtotal - inv.discount;
  const itemsHtml = inv.lines
    .map((item, idx) => {
      // "1 Can" for an item billed by the pack; other lines show the quantity only
      const q = item.unitLabel ? `${item.quantity} ${esc(item.unitLabel)}` : item.quantity;
      return `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center;">${idx + 1}</td>
          <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;"><strong>${esc(item.name)}</strong></td>
          <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center;">${q}</td>
          <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right;">${money(item.price)}</td>
          <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right; font-weight: bold;">${money(item.total)}</td>
        </tr>`;
    })
    .join('');

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>Invoice - ${esc(inv.invoiceNo)}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1E293B; padding: 24px; margin: 0; background-color: #ffffff; }
          .header { display: flex; justify-content: space-between; border-bottom: 3px solid #0E5E5A; padding-bottom: 16px; margin-bottom: 24px; }
          .biz-name { font-size: 26px; font-weight: 800; color: #0E5E5A; margin: 0; }
          .biz-sub { font-size: 13px; color: #64748B; margin: 3px 0; }
          .inv-title { font-size: 26px; font-weight: 800; color: #0F172A; text-align: right; margin: 0; }
          .inv-meta { text-align: right; font-size: 13px; color: #64748B; margin: 3px 0; }
          .details-grid { display: flex; gap: 20px; margin-bottom: 24px; }
          .box { flex: 1; background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px; }
          .box-title { font-size: 11px; text-transform: uppercase; font-weight: 700; color: #64748B; margin-bottom: 6px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
          th { background-color: #0E5E5A; color: white; padding: 10px; text-align: left; font-size: 13px; }
          .totals-table { width: 320px; margin-left: auto; margin-bottom: 30px; font-size: 14px; }
          .totals-table td { padding: 8px; }
          .grand-total { font-size: 18px; font-weight: 800; color: #0E5E5A; border-top: 2px solid #0E5E5A; }
          .footer { border-top: 1px solid #E2E8F0; padding-top: 16px; font-size: 12px; color: #64748B; text-align: center; }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1 class="biz-name">💰 ${esc(profile.businessName || 'Credit Ledger')}</h1>
            ${profile.ownerName ? `<p class="biz-sub">Proprietor: ${esc(profile.ownerName)}</p>` : ''}
            ${profile.phone ? `<p class="biz-sub">Phone: ${esc(profile.phone)}</p>` : ''}
            ${profile.address ? `<p class="biz-sub">${esc(profile.address)}</p>` : ''}
            ${profile.gstNumber && inv.tax > 0 ? `<p class="biz-sub">GST: ${esc(profile.gstNumber)}</p>` : ''}
          </div>
          <div>
            <h2 class="inv-title">${inv.tax > 0 ? 'TAX INVOICE' : 'INVOICE'}</h2>
            <p class="inv-meta"><strong>Invoice No:</strong> ${esc(inv.invoiceNo)}</p>
            <p class="inv-meta"><strong>Date:</strong> ${esc(formatDate(inv.date))}</p>
          </div>
        </div>

        <div class="details-grid">
          <div class="box">
            <div class="box-title">Billed To (Customer)</div>
            <div style="font-size: 16px; font-weight: 700; color: #0F172A;">${esc(inv.customerName)}</div>
            <div style="font-size: 13px; color: #64748B; margin-top: 4px;">Phone: ${esc(inv.customerPhone || '—')}</div>
          </div>
          ${
            profile.upiId
              ? `
          <div class="box" style="border-left: 4px solid #10B981;">
            <div class="box-title">Payment Options</div>
            <div style="font-size: 14px; font-weight: 600; color: #10B981;">Pay via UPI</div>
            <div style="font-size: 13px; font-weight: bold; color: #0F172A; margin-top: 4px;">${esc(profile.upiId)}</div>
            <div style="font-size: 11px; color: #64748B; margin-top: 2px;">Scan & pay via GPay / PhonePe / Paytm</div>
          </div>`
              : ''
          }
        </div>

        <table>
          <thead>
            <tr>
              <th style="width: 40px; text-align: center;">#</th>
              <th>Item Description</th>
              <th style="width: 60px; text-align: center;">Qty</th>
              <th style="width: 100px; text-align: right;">Unit Price</th>
              <th style="width: 120px; text-align: right;">Amount</th>
            </tr>
          </thead>
          <tbody>${itemsHtml}</tbody>
        </table>

        ${inv.pricesIncludeTax ? `<p style="font-size: 11px; color: #64748B; margin: -12px 0 16px;">Prices shown before GST (MRP includes ${inv.taxRate}% GST).</p>` : ''}

        <table class="totals-table">
          <tr>
            <td style="color: #64748B;">Subtotal:</td>
            <td style="text-align: right; font-weight: 600;">${money(inv.subtotal)}</td>
          </tr>
          ${
            inv.discount > 0
              ? `
          <tr>
            <td style="color: #64748B;">Discount:</td>
            <td style="text-align: right; font-weight: 600; color: #EF4444;">- ${money(inv.discount)}</td>
          </tr>
          <tr>
            <td style="color: #64748B;">Amount after discount:</td>
            <td style="text-align: right; font-weight: 600;">${money(taxable)}</td>
          </tr>`
              : ''
          }
          ${
            inv.tax > 0
              ? `
          <tr>
            <td style="color: #64748B;">Tax (${inv.taxRate}%):</td>
            <td style="text-align: right; font-weight: 600;">+ ${money(inv.tax)}</td>
          </tr>`
              : ''
          }
          <tr class="grand-total">
            <td>Grand Total:</td>
            <td style="text-align: right;">${money(inv.grandTotal)}</td>
          </tr>
        </table>

        <div class="footer">
          <p>Thank you for choosing ${esc(profile.businessName || 'our business')}! We appreciate your loyalty.</p>
        </div>
      </body>
    </html>`;
}

/**
 * Makes the invoice PDF and opens the share sheet (WhatsApp, Drive, print …); on the web, the
 * print window. Throws when the PDF cannot be made, so the caller can say so.
 */
export async function shareAppInvoicePdf(inv: AppInvoice, profile: BusinessProfile): Promise<void> {
  const html = appInvoiceHtml(inv, profile);
  if (Platform.OS === 'web') {
    // expo-print on the web prints the app's own page, not this HTML: open the invoice and print it
    const win = window.open('', '_blank');
    if (!win) throw new Error('The browser blocked the invoice window.');
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
    return;
  }
  const { uri } = await Print.printToFileAsync({ html });
  const fileName = `Invoice_${(inv.invoiceNo || 'INV').replace(/[\/\\]/g, '-')}_${(inv.customerName || 'Customer').trim()}`;
  await shareNamedPdf(uri, fileName);
}
