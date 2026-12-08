import type * as PdfLib from 'pdf-lib';
import { sortBills, type SavedBill } from './gstBills';

/**
 * pdf-lib's ready-made single-file build, loaded only when a PDF is made (the app's bundler
 * cannot load pdf-lib's own build: it fails on its tslib import).
 */
function loadPdfLib(): typeof PdfLib {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('pdf-lib/dist/pdf-lib.min.js');
}

export interface MergedBills {
  /** The PDF, base64 ('' when no bill had a saved copy) */
  base64: string;
  /** Bills put in */
  merged: number;
  /** Bills with no saved copy (invoice numbers), left out */
  missing: string[];
}

/** "data:application/pdf;base64,JVBER…" → "JVBER…" */
const base64Of = (data: string) => (data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data);

/** The saved copies of the bills, one after another in bill order, pages exactly as saved. */
export async function mergeSavedBills(
  bills: SavedBill[],
  /** The saved PDF of a bill (data URL or base64), or null */
  savedPdf: (attachmentId: string) => Promise<string | null>
): Promise<MergedBills> {
  const { PDFDocument } = loadPdfLib();
  const out = await PDFDocument.create();
  const result: MergedBills = { base64: '', merged: 0, missing: [] };
  for (const bill of sortBills(bills)) {
    try {
      const data = bill.attachmentId ? await savedPdf(bill.attachmentId) : null;
      if (!data) {
        result.missing.push(bill.invoiceNo);
        continue;
      }
      const copy = await PDFDocument.load(base64Of(data), { ignoreEncryption: true });
      const pages = await out.copyPages(copy, copy.getPageIndices());
      pages.forEach((page) => out.addPage(page));
      result.merged++;
    } catch (error) {
      console.warn('Saved copy not added for', bill.invoiceNo, error);
      result.missing.push(bill.invoiceNo);
    }
  }
  result.base64 = out.getPageCount() ? await out.saveAsBase64() : '';
  return result;
}
