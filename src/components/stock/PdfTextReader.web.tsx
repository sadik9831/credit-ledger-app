import { useEffect, useEffectEvent } from 'react';
import { EXTRACT_PDF_TEXT_JS, PDFJS_URL, type PdfTextResult } from '../../utils/pdfTextSource';

interface Props {
  /** The PDF, base64 (without the data: prefix) */
  base64: string;
  onDone: (result: PdfTextResult) => void;
}

let pdfjsLoading: Promise<void> | null = null;

function loadPdfjs(): Promise<void> {
  if ((window as any).pdfjsLib) return Promise.resolve();
  if (!pdfjsLoading) {
    pdfjsLoading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_URL;
      script.onload = () => resolve();
      script.onerror = () => {
        pdfjsLoading = null;
        reject(new Error('NO_PDFJS'));
      };
      document.head.appendChild(script);
    });
  }
  return pdfjsLoading;
}

/** Web: reads the text of a PDF with pdf.js in this page; calls onDone once. */
export function PdfTextReader({ base64, onDone }: Props) {
  const report = useEffectEvent((result: PdfTextResult) => onDone(result));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await loadPdfjs();
        // The same extraction code the phone runs in its web view
        const extract = new Function(`${EXTRACT_PDF_TEXT_JS}; return extractPdfText;`)() as (
          data: string
        ) => Promise<NonNullable<PdfTextResult['pages']>>;
        const pages = await extract(base64);
        if (!cancelled) report({ pages });
      } catch (error: any) {
        if (!cancelled) report({ error: String(error?.message || error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base64]);

  return null;
}
