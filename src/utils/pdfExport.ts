import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform, Alert } from 'react-native';
import * as XLSX from 'xlsx';
import { BusinessProfile } from '../context/BusinessContext';
import { formatDate, formatDateForFileName } from './dateFilters';
import { formatIndianAmount } from './textFormatting';

interface TransactionItem {
  id: string;
  type: string;
  amount: number;
  description: string;
  date: any;
  txnNo?: string;
}

/**
 * Copies a generated PDF to a clean, readable filename before sharing
 * so the receiver sees "Customer_Statement_Ramesh_2026-11-15.pdf" instead of random UUIDs.
 */
export async function shareNamedPdf(tempUri: string, cleanBaseName: string) {
  if (Platform.OS === 'web') {
    return;
  }
  const sanitized = cleanBaseName.replace(/[^a-zA-Z0-9_\-]/g, '_').replace(/_+/g, '_');
  try {
    const legacyFs = await import('expo-file-system/legacy');
    const targetDir = legacyFs.cacheDirectory || legacyFs.documentDirectory || '';
    const targetUri = `${targetDir}${sanitized}.pdf`;

    await legacyFs.copyAsync({
      from: tempUri,
      to: targetUri,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(targetUri, {
        UTI: '.pdf',
        mimeType: 'application/pdf',
        dialogTitle: `${cleanBaseName}.pdf`,
      });
    } else {
      await Print.printAsync({ uri: targetUri });
    }
  } catch (err) {
    console.warn('Could not rename PDF file before sharing, falling back to temp URI:', err);
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(tempUri, {
        UTI: '.pdf',
        mimeType: 'application/pdf',
        dialogTitle: `${cleanBaseName}.pdf`,
      });
    } else {
      await Print.printAsync({ uri: tempUri });
    }
  }
}

/**
 * Creates and shares a PDF statement for a customer ledger.
 */
export async function exportCustomerStatementPDF(
  customer: { name: string; phone?: string },
  transactions: TransactionItem[],
  balance: number,
  business: BusinessProfile
) {
  try {
    let totalCredit = 0;
    let totalPayment = 0;
    transactions.forEach((t) => {
      if (t.type === 'credit') totalCredit += t.amount;
      else if (t.type === 'payment') totalPayment += t.amount;
    });

    const rowsHtml = transactions
      .map((t, idx) => {
        const isCredit = t.type === 'credit';
        const formattedDate = formatDate(t.date);
        return `
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center; font-size: 11px; font-weight: bold; color: #0B4F4B;">${t.txnNo || idx + 1}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;">${formattedDate}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;">${t.description || '—'}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-transform: capitalize;">
              <span style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: bold; background-color: ${
                isCredit ? '#DCFCE7' : '#F3E8FF'
              }; color: ${isCredit ? '#15803D' : '#6B21A8'};">
                ${isCredit ? 'Credit / Purchase' : 'Payment Received'}
              </span>
            </td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right; font-weight: bold; color: ${
              isCredit ? '#15803D' : '#6B21A8'
            };">
              ${isCredit ? '+' : '-'} ₹${formatIndianAmount(t.amount)}
            </td>
          </tr>
        `;
      })
      .join('');

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Customer Statement - ${customer.name}</title>
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
              color: #1E293B;
              margin: 0;
              padding: 24px;
              background-color: #ffffff;
            }
            .header-table {
              width: 100%;
              margin-bottom: 24px;
              border-bottom: 2px solid #0E5E5A;
              padding-bottom: 16px;
            }
            .biz-name {
              font-size: 24px;
              font-weight: 800;
              color: #0E5E5A;
              margin: 0;
            }
            .biz-sub {
              font-size: 13px;
              color: #64748B;
              margin: 4px 0 0 0;
            }
            .doc-title {
              text-align: right;
              font-size: 20px;
              font-weight: 700;
              color: #0F172A;
              margin: 0;
            }
            .doc-date {
              text-align: right;
              font-size: 12px;
              color: #64748B;
              margin: 4px 0 0 0;
            }
            .info-cards {
              display: flex;
              gap: 16px;
              margin-bottom: 24px;
            }
            .card {
              flex: 1;
              background-color: #F8FAFC;
              border: 1px solid #E2E8F0;
              border-radius: 8px;
              padding: 14px;
            }
            .card-title {
              font-size: 11px;
              text-transform: uppercase;
              letter-spacing: 0.5px;
              color: #64748B;
              font-weight: 700;
              margin-bottom: 6px;
            }
            .card-content {
              font-size: 14px;
              font-weight: 600;
              color: #0F172A;
            }
            .summary-box {
              display: flex;
              gap: 12px;
              margin-bottom: 24px;
            }
            .summary-pill {
              flex: 1;
              padding: 12px;
              border-radius: 8px;
              text-align: center;
            }
            .table {
              width: 100%;
              border-collapse: collapse;
              margin-bottom: 30px;
              font-size: 13px;
            }
            .table th {
              background-color: #0E5E5A;
              color: #ffffff;
              padding: 10px;
              text-align: left;
              font-weight: 600;
            }
            .footer {
              border-top: 1px solid #E2E8F0;
              padding-top: 16px;
              text-align: center;
              font-size: 11px;
              color: #94A3B8;
            }
          </style>
        </head>
        <body>
          <table class="header-table">
            <tr>
              <td>
                <h1 class="biz-name">💰 ${business.businessName || 'Credit Ledger'}</h1>
                <p class="biz-sub">
                  ${business.ownerName ? `Owner: ${business.ownerName} &bull; ` : ''}
                  ${business.phone ? `Phone: ${business.phone}` : ''}
                </p>
                ${business.address ? `<p class="biz-sub">${business.address}</p>` : ''}
                ${business.upiId ? `<p class="biz-sub"><strong>UPI ID:</strong> ${business.upiId}</p>` : ''}
              </td>
              <td style="vertical-align: top;">
                <h2 class="doc-title">CUSTOMER STATEMENT</h2>
                <p class="doc-date">Generated on: ${formatDate(new Date())}</p>
                ${business.gstNumber ? `<p class="doc-date">GST: ${business.gstNumber}</p>` : ''}
              </td>
            </tr>
          </table>

          <div class="info-cards">
            <div class="card">
              <div class="card-title">Customer Details</div>
              <div class="card-content" style="font-size: 16px;">${customer.name}</div>
              <div style="font-size: 13px; color: #64748B; margin-top: 4px;">
                Phone: ${customer.phone || 'Not specified'}
              </div>
            </div>

            <div class="card" style="border-left: 4px solid ${balance > 0 ? '#10B981' : balance < 0 ? '#EF4444' : '#64748B'};">
              <div class="card-title">Net Outstanding Balance</div>
              <div class="card-content" style="font-size: 22px; color: ${balance > 0 ? '#10B981' : balance < 0 ? '#EF4444' : '#64748B'};">
                ₹${formatIndianAmount(Math.abs(balance))}
              </div>
              <div style="font-size: 12px; font-weight: 600; color: #64748B; margin-top: 4px;">
                ${balance > 0 ? '⬆ Customer Owes' : balance < 0 ? '⬇ You Owe Customer' : '✔ Settled'}
              </div>
            </div>
          </div>

          <div class="summary-box">
            <div class="summary-pill" style="background-color: #DCFCE7;">
              <div style="font-size: 11px; color: #166534; font-weight: 600;">Total Purchases (Credit)</div>
              <div style="font-size: 18px; color: #15803D; font-weight: bold; margin-top: 2px;">
                ₹${formatIndianAmount(totalCredit)}
              </div>
            </div>
            <div class="summary-pill" style="background-color: #F3E8FF;">
              <div style="font-size: 11px; color: #6B21A8; font-weight: 600;">Total Payments Received</div>
              <div style="font-size: 18px; color: #7E22CE; font-weight: bold; margin-top: 2px;">
                ₹${formatIndianAmount(totalPayment)}
              </div>
            </div>
            <div class="summary-pill" style="background-color: #E3F1EF;">
              <div style="font-size: 11px; color: #0E5E5A; font-weight: 600;">Total Transactions</div>
              <div style="font-size: 18px; color: #0E5E5A; font-weight: bold; margin-top: 2px;">
                ${transactions.length}
              </div>
            </div>
          </div>

          <table class="table">
            <thead>
              <tr>
                <th style="width: 80px; text-align: center;">CTN No</th>
                <th style="width: 100px;">Date</th>
                <th>Description</th>
                <th style="width: 140px;">Type</th>
                <th style="width: 110px; text-align: right;">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94A3B8;">No transactions found</td></tr>'}
            </tbody>
          </table>

          <div class="footer">
            <p>This is a computer-generated account statement from ${business.businessName || 'Credit Ledger'}.</p>
            <p>Thank you for doing business with us!</p>
          </div>
        </body>
      </html>
    `;

    if (Platform.OS === 'web') {
      await Print.printAsync({ html });
      return;
    }

    const { uri } = await Print.printToFileAsync({ html });
    const cleanFileName = `Customer_Statement_${customer.name}_${formatDateForFileName()}`;
    await shareNamedPdf(uri, cleanFileName);
  } catch (error) {
    console.error('Error generating PDF:', error);
    Alert.alert('Export Error', 'Could not generate PDF statement.');
  }
}

/**
 * Creates and shares a PDF statement for a vendor ledger.
 */
export async function exportVendorStatementPDF(
  vendor: { name: string; phone?: string },
  transactions: TransactionItem[],
  balance: number,
  business: BusinessProfile
) {
  try {
    let totalDebit = 0;
    let totalPayment = 0;
    transactions.forEach((t) => {
      if (t.type === 'debit') totalDebit += t.amount;
      else if (t.type === 'payment') totalPayment += t.amount;
    });

    const rowsHtml = transactions
      .map((t, idx) => {
        const isDebit = t.type === 'debit';
        const formattedDate = formatDate(t.date);
        return `
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center; font-size: 11px; font-weight: bold; color: #0B4F4B;">${t.txnNo || idx + 1}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;">${formattedDate}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;">${t.description || '—'}</td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-transform: capitalize;">
              <span style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: bold; background-color: ${
                isDebit ? '#FFEDD5' : '#F3E8FF'
              }; color: ${isDebit ? '#C2410C' : '#6B21A8'};">
                ${isDebit ? 'Purchase on Credit' : 'Payment Made'}
              </span>
            </td>
            <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right; font-weight: bold; color: ${
              isDebit ? '#C2410C' : '#6B21A8'
            };">
              ${isDebit ? '+' : '-'} ₹${formatIndianAmount(t.amount)}
            </td>
          </tr>
        `;
      })
      .join('');

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Vendor Statement - ${vendor.name}</title>
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
              color: #1E293B;
              margin: 0;
              padding: 24px;
              background-color: #ffffff;
            }
            .header-table {
              width: 100%;
              margin-bottom: 24px;
              border-bottom: 2px solid #C2410C;
              padding-bottom: 16px;
            }
            .biz-name {
              font-size: 24px;
              font-weight: 800;
              color: #0E5E5A;
              margin: 0;
            }
            .biz-sub {
              font-size: 13px;
              color: #64748B;
              margin: 4px 0 0 0;
            }
            .doc-title {
              text-align: right;
              font-size: 20px;
              font-weight: 700;
              color: #C2410C;
              margin: 0;
            }
            .doc-date {
              text-align: right;
              font-size: 12px;
              color: #64748B;
              margin: 4px 0 0 0;
            }
            .info-cards {
              display: flex;
              gap: 16px;
              margin-bottom: 24px;
            }
            .card {
              flex: 1;
              background-color: #F8FAFC;
              border: 1px solid #E2E8F0;
              border-radius: 8px;
              padding: 14px;
            }
            .card-title {
              font-size: 11px;
              text-transform: uppercase;
              letter-spacing: 0.5px;
              color: #64748B;
              font-weight: 700;
              margin-bottom: 6px;
            }
            .card-content {
              font-size: 14px;
              font-weight: 600;
              color: #0F172A;
            }
            .summary-box {
              display: flex;
              gap: 12px;
              margin-bottom: 24px;
            }
            .summary-pill {
              flex: 1;
              padding: 12px;
              border-radius: 8px;
              text-align: center;
            }
            .table {
              width: 100%;
              border-collapse: collapse;
              margin-bottom: 30px;
              font-size: 13px;
            }
            .table th {
              background-color: #C2410C;
              color: #ffffff;
              padding: 10px;
              text-align: left;
              font-weight: 600;
            }
            .footer {
              border-top: 1px solid #E2E8F0;
              padding-top: 16px;
              text-align: center;
              font-size: 11px;
              color: #94A3B8;
            }
          </style>
        </head>
        <body>
          <table class="header-table">
            <tr>
              <td>
                <h1 class="biz-name">💰 ${business.businessName || 'Credit Ledger'}</h1>
                <p class="biz-sub">
                  ${business.ownerName ? `Owner: ${business.ownerName} &bull; ` : ''}
                  ${business.phone ? `Phone: ${business.phone}` : ''}
                </p>
                ${business.address ? `<p class="biz-sub">${business.address}</p>` : ''}
              </td>
              <td style="vertical-align: top;">
                <h2 class="doc-title">VENDOR STATEMENT</h2>
                <p class="doc-date">Generated on: ${formatDate(new Date())}</p>
              </td>
            </tr>
          </table>

          <div class="info-cards">
            <div class="card">
              <div class="card-title">Vendor / Supplier</div>
              <div class="card-content" style="font-size: 16px;">${vendor.name}</div>
              <div style="font-size: 13px; color: #64748B; margin-top: 4px;">
                Phone: ${vendor.phone || 'Not specified'}
              </div>
            </div>

            <div class="card" style="border-left: 4px solid #C2410C;">
              <div class="card-title">Net Payable Balance</div>
              <div class="card-content" style="font-size: 22px; color: #C2410C;">
                ₹${formatIndianAmount(Math.abs(balance))}
              </div>
              <div style="font-size: 12px; font-weight: 600; color: #64748B; margin-top: 4px;">
                ${balance > 0 ? '⬆ You Owe Vendor' : balance < 0 ? '⬇ Vendor Owes You' : '✔ Settled'}
              </div>
            </div>
          </div>

          <div class="summary-box">
            <div class="summary-pill" style="background-color: #FFEDD5;">
              <div style="font-size: 11px; color: #9A3412; font-weight: 600;">Total Purchases</div>
              <div style="font-size: 18px; color: #C2410C; font-weight: bold; margin-top: 2px;">
                ₹${formatIndianAmount(totalDebit)}
              </div>
            </div>
            <div class="summary-pill" style="background-color: #F3E8FF;">
              <div style="font-size: 11px; color: #6B21A8; font-weight: 600;">Total Payments Made</div>
              <div style="font-size: 18px; color: #7E22CE; font-weight: bold; margin-top: 2px;">
                ₹${formatIndianAmount(totalPayment)}
              </div>
            </div>
            <div class="summary-pill" style="background-color: #E3F1EF;">
              <div style="font-size: 11px; color: #0E5E5A; font-weight: 600;">Total Transactions</div>
              <div style="font-size: 18px; color: #0E5E5A; font-weight: bold; margin-top: 2px;">
                ${transactions.length}
              </div>
            </div>
          </div>

          <table class="table">
            <thead>
              <tr>
                <th style="width: 80px; text-align: center;">VTN No</th>
                <th style="width: 100px;">Date</th>
                <th>Description</th>
                <th style="width: 140px;">Type</th>
                <th style="width: 110px; text-align: right;">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94A3B8;">No transactions found</td></tr>'}
            </tbody>
          </table>

          <div class="footer">
            <p>Computer-generated vendor ledger statement.</p>
          </div>
        </body>
      </html>
    `;

    if (Platform.OS === 'web') {
      await Print.printAsync({ html });
      return;
    }

    const { uri } = await Print.printToFileAsync({ html });
    const cleanFileName = `Vendor_Statement_${vendor.name}_${formatDateForFileName()}`;
    await shareNamedPdf(uri, cleanFileName);
  } catch (error) {
    console.error('Error generating vendor PDF:', error);
    Alert.alert('Export Error', 'Could not generate vendor statement.');
  }
}

/**
 * Creates and shares a consolidated Reports PDF.
 */
export async function exportReportsPDF(
  transactions: any[],
  totals: { totalCredit: number; totalDebit: number; totalPayment: number },
  filterInfo: { type: string; dateRange: string },
  business: BusinessProfile
) {
  try {
    const rowsHtml = transactions
      .map((t, idx) => {
        const isPos = t.type === 'credit' || t.type === 'debit';
        return `
          <tr>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0; text-align: center; font-size: 10px; font-weight: bold; color: #0B4F4B;">${t.txnNo || idx + 1}</td>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0;">${formatDate(t.date)}</td>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0;">
              <strong>${t.name || '—'}</strong><br/>
              <span style="font-size: 11px; color: #64748B;">${t.description || ''}</span>
            </td>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0; text-transform: capitalize;">
              ${t.source === 'quick_payment' ? '⚡ Quick' : t.source === 'customer' ? '👥 Customer' : '🏢 Vendor'}
            </td>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0; text-transform: capitalize;">
              ${t.type}
            </td>
            <td style="padding: 8px; border-bottom: 1px solid #E2E8F0; text-align: right; font-weight: bold; color: ${
              isPos ? '#10B981' : '#8B5CF6'
            };">
              ${isPos ? '+' : '-'} ₹${formatIndianAmount(t.amount)}
            </td>
          </tr>
        `;
      })
      .join('');

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Consolidated Audit Report</title>
          <style>
            body { font-family: sans-serif; padding: 20px; color: #1E293B; }
            h1 { color: #0E5E5A; margin-bottom: 4px; }
            .meta { font-size: 13px; color: #64748B; margin-bottom: 20px; }
            .kpis { display: flex; gap: 12px; margin-bottom: 20px; }
            .kpi { flex: 1; padding: 12px; border-radius: 8px; text-align: center; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th { background-color: #0E5E5A; color: white; padding: 8px; text-align: left; }
          </style>
        </head>
        <body>
          <h1>💰 ${business.businessName || 'Credit Ledger'}</h1>
          <div class="meta">
            <strong>Audit & Transactions Report</strong> &bull; Generated: ${formatDate(new Date())}<br/>
            Filters Applied: Type: <strong>${filterInfo.type}</strong> | Range: <strong>${filterInfo.dateRange}</strong>
          </div>

          <div class="kpis">
            <div class="kpi" style="background: #DCFCE7;">
              <div style="font-size: 11px; color: #15803D;">Customer Credits</div>
              <div style="font-size: 16px; font-weight: bold; color: #15803D;">₹${formatIndianAmount(totals.totalCredit)}</div>
            </div>
            <div class="kpi" style="background: #FFEDD5;">
              <div style="font-size: 11px; color: #C2410C;">Vendor Debits</div>
              <div style="font-size: 16px; font-weight: bold; color: #C2410C;">₹${formatIndianAmount(totals.totalDebit)}</div>
            </div>
            <div class="kpi" style="background: #F3E8FF;">
              <div style="font-size: 11px; color: #7E22CE;">Total Payments</div>
              <div style="font-size: 16px; font-weight: bold; color: #7E22CE;">₹${formatIndianAmount(totals.totalPayment)}</div>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 70px; text-align: center;">CTN / VTN</th>
                <th style="width: 90px;">Date</th>
                <th>Entity & Description</th>
                <th style="width: 90px;">Source</th>
                <th style="width: 80px;">Type</th>
                <th style="width: 90px; text-align: right;">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="6" style="text-align: center; padding: 20px;">No records found</td></tr>'}
            </tbody>
          </table>
        </body>
      </html>
    `;

    if (Platform.OS === 'web') {
      await Print.printAsync({ html });
      return;
    }

    const { uri } = await Print.printToFileAsync({ html });
    const cleanFileName = `Credit_Ledger_Report_${formatDateForFileName()}`;
    await shareNamedPdf(uri, cleanFileName);
  } catch (error) {
    console.error('Error generating report PDF:', error);
    Alert.alert('Export Error', 'Could not generate report PDF.');
  }
}

/**
 * Exports data as a native Microsoft Excel spreadsheet (.xlsx).
 */
export async function exportExcel(
  filename: string,
  headers: string[],
  rows: (string | number)[][],
  sheetName = 'Transactions'
) {
  try {
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    if (Platform.OS === 'web') {
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'binary' });
      const buf = new ArrayBuffer(wbout.length);
      const view = new Uint8Array(buf);
      for (let i = 0; i < wbout.length; i++) {
        view[i] = wbout.charCodeAt(i) & 0xff;
      }
      const blob = new Blob([buf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${filename}.xlsx`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    // Native mobile devices (Android / iOS): write .xlsx to file system and share
    const base64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    const legacyFs = await import('expo-file-system/legacy');
    const fileUri = `${legacyFs.cacheDirectory || legacyFs.documentDirectory}${filename}.xlsx`;

    await legacyFs.writeAsStringAsync(fileUri, base64, {
      encoding: legacyFs.EncodingType.Base64,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dialogTitle: `Export ${filename}.xlsx`,
        UTI: 'com.microsoft.excel.xlsx',
      });
    } else {
      Alert.alert('Excel Exported', `Saved to ${fileUri}`);
    }
  } catch (error) {
    console.error('Error exporting Excel:', error);
    Alert.alert('Export Error', 'Failed to generate Excel spreadsheet.');
  }
}

/**
 * Exports a multi-sheet Microsoft Excel workbook (.xlsx) - used for Full Database Backup.
 */
export async function exportMultiSheetExcel(
  filename: string,
  sheets: { name: string; headers: string[]; rows: (string | number)[][] }[]
) {
  try {
    const wb = XLSX.utils.book_new();

    sheets.forEach((sheet) => {
      const ws = XLSX.utils.aoa_to_sheet([sheet.headers, ...sheet.rows]);
      XLSX.utils.book_append_sheet(wb, ws, sheet.name.substring(0, 31)); // Excel limit 31 chars per sheet name
    });

    if (Platform.OS === 'web') {
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'binary' });
      const buf = new ArrayBuffer(wbout.length);
      const view = new Uint8Array(buf);
      for (let i = 0; i < wbout.length; i++) {
        view[i] = wbout.charCodeAt(i) & 0xff;
      }
      const blob = new Blob([buf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${filename}.xlsx`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    const base64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    const legacyFs = await import('expo-file-system/legacy');
    const fileUri = `${legacyFs.cacheDirectory || legacyFs.documentDirectory}${filename}.xlsx`;

    await legacyFs.writeAsStringAsync(fileUri, base64, {
      encoding: legacyFs.EncodingType.Base64,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dialogTitle: `Backup ${filename}.xlsx`,
        UTI: 'com.microsoft.excel.xlsx',
      });
    } else {
      Alert.alert('Excel Backup Saved', `File stored at ${fileUri}`);
    }
  } catch (error) {
    console.error('Error exporting multi-sheet Excel:', error);
    Alert.alert('Export Error', 'Failed to generate multi-sheet Excel backup.');
  }
}

/**
 * Exports data as a standard UTF-8 CSV file.
 */
export async function exportCSV(
  filename: string,
  headers: string[],
  rows: (string | number)[][]
) {
  try {
    const csvContent = [
      headers.join(','),
      ...rows.map((row) =>
        row
          .map((cell) => {
            const str = String(cell ?? '');
            if (str.includes(',') || str.includes('"') || str.includes('\n')) {
              return `"${str.replace(/"/g, '""')}"`;
            }
            return str;
          })
          .join(',')
      ),
    ].join('\n');

    if (Platform.OS === 'web') {
      const blob = new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${filename}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    // On native mobile devices, write a real .csv file with UTF-8 BOM for Excel compatibility
    const legacyFs = await import('expo-file-system/legacy');
    const fileUri = `${legacyFs.cacheDirectory || legacyFs.documentDirectory}${filename}.csv`;

    await legacyFs.writeAsStringAsync(fileUri, '﻿' + csvContent, {
      encoding: legacyFs.EncodingType.UTF8,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'text/csv',
        dialogTitle: `Export ${filename}.csv`,
        UTI: 'public.comma-separated-values-text',
      });
    } else {
      Alert.alert('CSV Exported', `Saved to ${fileUri}`);
    }
  } catch (error) {
    console.error('Error exporting CSV:', error);
    Alert.alert('Export Error', 'Failed to export CSV.');
  }
}

/**
 * Exports data as a structured JSON file.
 */
export async function exportJSON(filename: string, data: any) {
  try {
    const jsonStr = JSON.stringify(data, null, 2);

    if (Platform.OS === 'web') {
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${filename}.json`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    const legacyFs = await import('expo-file-system/legacy');
    const fileUri = `${legacyFs.cacheDirectory || legacyFs.documentDirectory}${filename}.json`;

    await legacyFs.writeAsStringAsync(fileUri, jsonStr, {
      encoding: legacyFs.EncodingType.UTF8,
    });

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'application/json',
        dialogTitle: `Backup ${filename}.json`,
        UTI: 'public.json',
      });
    } else {
      Alert.alert('JSON Backup Saved', `File stored at ${fileUri}`);
    }
  } catch (error) {
    console.error('Error exporting JSON:', error);
    Alert.alert('Export Error', 'Failed to export JSON file.');
  }
}
