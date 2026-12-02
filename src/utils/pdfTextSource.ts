/**
 * pdf.js (the same version the invoice website uses for its scanner) reads a PDF's text with
 * the position of each piece. It is loaded from the internet the first time a bill is read.
 */
export const PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
export const PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

/** Bills longer than this are read up to here */
export const MAX_PDF_PAGES = 6;

/**
 * Plain JavaScript for a page where pdf.js is loaded (a hidden web view on the phone, the
 * browser on the web): `extractPdfText(base64)` → [{ page, items: [{ s, x, y, w, h }] }].
 */
export const EXTRACT_PDF_TEXT_JS = `
async function extractPdfText(base64) {
  var lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
  if (!lib) throw new Error('NO_PDFJS');
  lib.GlobalWorkerOptions.workerSrc = '${PDFJS_WORKER_URL}';
  var raw = atob(base64);
  var bytes = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  var pdf = await lib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  var pages = [];
  var last = Math.min(pdf.numPages, ${MAX_PDF_PAGES});
  for (var p = 1; p <= last; p++) {
    var page = await pdf.getPage(p);
    var content = await page.getTextContent();
    var items = [];
    for (var k = 0; k < content.items.length; k++) {
      var it = content.items[k];
      if (!it.str || !it.str.trim()) continue;
      var t = it.transform;
      items.push({ s: it.str, x: t[4], y: t[5], w: it.width || 0, h: Math.abs(t[3]) || it.height || 8 });
    }
    pages.push({ page: p, items: items });
  }
  return pages;
}
`;

export type PdfTextResult = { pages?: import('./billPdf').RawPdfPage[]; error?: string };
