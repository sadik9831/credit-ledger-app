import { READ_IMAGE_TEXT_JS } from './ocrSource';
import { EXTRACT_PDF_TEXT_JS, type PdfTextResult } from './pdfTextSource';

export type ReaderMessage = PdfTextResult & {
  small?: string;
  scan?: string;
  progress?: number;
  pass?: number;
};

export interface FrameProps {
  html: string;
  data: string;
  wantSmall: boolean;
  /** True requests the alternate photo layout on the same prepared canvas. */
  onMessage: (message: ReaderMessage) => boolean;
}

/** Only library code is embedded into the document. Bill data is passed after load. */
export function readerPage(library: string, kind: 'pdf' | 'photo') {
  return library + `<script>
function send(message) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.reportBill(message);
}
function fail(error) { send({ error: String(error && error.message || error || 'READ_FAILED') }); }
var workerUrl = URL.createObjectURL(new Blob([document.getElementById('worker').textContent], { type: 'application/javascript' }));
${kind === 'pdf' ? EXTRACT_PDF_TEXT_JS : READ_IMAGE_TEXT_JS}
window.readBill = async function (data, wantSmall, pass) {
  try {
    var pages = await ${kind === 'pdf' ? 'extractPdfText(data)' : "readImageText(data, pass === 2 ? '11' : '6', wantSmall)"};
    if (pages) send({ pages: pages, pass: pass });
  } catch (e) { fail(e); }
};
</script></body></html>`;
}
