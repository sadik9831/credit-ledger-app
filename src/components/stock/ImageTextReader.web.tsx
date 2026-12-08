import { useEffect, useEffectEvent } from 'react';
import { READ_IMAGE_TEXT_JS, TESSERACT_URL } from '../../utils/ocrSource';
import type { PdfTextResult } from '../../utils/pdfTextSource';

interface Props {
  /** The photo: data:image/jpeg;base64,… */
  dataUrl: string;
  /** Called with each reading (page mode '6' first); return true to read it again in mode '11'. */
  onReading: (result: PdfTextResult, psm: string) => boolean;
  /** Wanted when the photo is too big to keep: a smaller copy (JPEG) to attach to the entry */
  onSmallCopy?: (dataUrl: string) => void;
}

let tesseractLoading: Promise<void> | null = null;

function loadTesseract(): Promise<void> {
  if ((window as any).Tesseract) return Promise.resolve();
  if (!tesseractLoading) {
    tesseractLoading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TESSERACT_URL;
      script.onload = () => resolve();
      script.onerror = () => {
        tesseractLoading = null;
        reject(new Error('NO_TESSERACT'));
      };
      document.head.appendChild(script);
    });
  }
  return tesseractLoading;
}

// One reader for the page: its Tesseract worker is kept between photos
let reader: {
  readImageText: (dataUrl: string, psm: string) => Promise<NonNullable<PdfTextResult['pages']>>;
  smallImageCopy: (dataUrl: string) => Promise<string>;
} | null = null;

/** Web: reads the words of a photo of a bill with Tesseract in this page. */
export function ImageTextReader({ dataUrl, onReading, onSmallCopy }: Props) {
  const report = useEffectEvent((result: PdfTextResult, psm: string) => onReading(result, psm));
  const giveSmallCopy = useEffectEvent((small: string) => onSmallCopy?.(small));
  const wantsSmallCopy = !!onSmallCopy;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await loadTesseract();
        // The same reading code the phone runs in its web view
        reader ??= new Function(`${READ_IMAGE_TEXT_JS}; return { readImageText, smallImageCopy };`)();
        if (wantsSmallCopy) {
          const small = await reader!.smallImageCopy(dataUrl).catch(() => '');
          if (small && !cancelled) giveSmallCopy(small);
        }
        const first = await reader!.readImageText(dataUrl, '6');
        if (cancelled || !report({ pages: first }, '6')) return;
        const second = await reader!.readImageText(dataUrl, '11');
        if (!cancelled) report({ pages: second }, '11');
      } catch (error: any) {
        if (!cancelled) report({ error: String(error?.message || error) }, '');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataUrl, wantsSmallCopy]);

  return null;
}
