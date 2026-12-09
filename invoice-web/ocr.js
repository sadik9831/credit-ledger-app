/**
 * OCR: scan a GST certificate, an old bill or a visiting card / letterhead and fill in the
 * customer's name, address and GSTIN.
 *
 *  - PDFs with real text (e.g. the GST certificate downloaded from the GST portal) are read
 *    directly — exact, instant, no scanning errors. Only photo/scanned PDFs are OCR'd.
 *  - Photos are enlarged/reduced to a size Tesseract reads well and contrast-boosted, so small
 *    address text keeps all its characters.
 *  - The scanner engine is downloaded once and reused; every step shows progress, and slow
 *    steps time out with a clear message instead of hanging.
 *  - GSTINs are verified with their check digit, and this business's own name/GSTIN/address
 *    (printed on its own old bills) are never mistaken for the customer's.
 */

const OCR_TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const OCR_PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const OCR_PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// This business (printed on its own bills): never filled in as the customer
const OCR_OWN_GSTIN = '37GOMPS6036E1ZH';
const OCR_OWN_TEXT =
  /bismill?ah?\b|hydr?au?lics?\s+works|jagadeswari|99665\s*94717|9966594717|axis\s+bank|919020083297697|UTIB0002610|india\s*-\s*523316/i;

const OCR_ENGINE_TIMEOUT_MS = 90000;
const OCR_SCAN_TIMEOUT_MS = 120000;

let ocrWorkerPromise = null;
let ocrProgressHandler = null;
let ocrBusy = false;

// ---------------------------------------------------------------------------------------------
// Status / UI helpers
// ---------------------------------------------------------------------------------------------

function ocrEscape(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

/** message is plain text; **bold** parts are shown in bold. */
function setOCRStatus(message, statusType) {
  const statusEl = document.getElementById('ocr-status');
  if (!statusEl) return;
  statusEl.style.display = 'block';
  statusEl.className = statusType || 'loading';
  statusEl.innerHTML = ocrEscape(message)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function setOCRButtonsDisabled(disabled) {
  document.querySelectorAll('.ocr-section button').forEach((button) => {
    button.disabled = disabled;
    button.style.opacity = disabled ? '0.5' : '';
  });
}

function showOCRRawText(text) {
  const box = document.getElementById('ocr-raw');
  const area = document.getElementById('ocr-raw-text');
  if (!box || !area) return;
  area.value = text || '';
  box.style.display = text ? 'block' : 'none';
}

function triggerOCRInput(id) {
  if (ocrBusy) return;
  const el = document.getElementById(id);
  if (el) {
    el.value = '';
    el.click();
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function loadScriptOnce(src, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () =>
      window[globalName] ? resolve(window[globalName]) : reject(new Error(`${globalName} did not load`));
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not download the scanner. Please check the internet connection.'));
    };
    document.head.appendChild(script);
  });
}

// ---------------------------------------------------------------------------------------------
// Scanner engine (Tesseract), created once and reused
// ---------------------------------------------------------------------------------------------

function getOCRWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      await loadScriptOnce(OCR_TESSERACT_URL, 'Tesseract');
      const worker = await Tesseract.createWorker('eng', 1, {
        logger: (m) => ocrProgressHandler && ocrProgressHandler(m),
      });
      // Page mode 3 = automatic layout. (Tesseract.js otherwise reads the page as ONE block of
      // text, which turns table rows like those of the GST certificate into nonsense.)
      await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });
      worker.pageMode = '3';
      return worker;
    })();
    ocrWorkerPromise.catch(() => {
      ocrWorkerPromise = null; // try again next time
    });
  }
  return ocrWorkerPromise;
}

async function resetOCRWorker() {
  const pending = ocrWorkerPromise;
  ocrWorkerPromise = null;
  if (pending) {
    try {
      (await pending).terminate();
    } catch {
      // already gone
    }
  }
}

function describeOCRProgress(m) {
  const pct = Math.round((m.progress || 0) * 100);
  switch (m.status) {
    case 'loading tesseract core':
      return `Downloading scanner (first time only)... **${pct}%**`;
    case 'loading language traineddata':
    case 'loading language traineddata (from cache)':
      return `Downloading English reader (first time only)... **${pct}%**`;
    case 'initializing tesseract':
    case 'initializing api':
    case 'initialized api':
      return 'Starting scanner...';
    case 'recognizing text':
      return `Reading text... **${pct}%**`;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Image preparation
// ---------------------------------------------------------------------------------------------

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This photo format cannot be opened. Please use a JPG or PNG photo (or the Camera button).'));
    };
    img.src = url;
  });
}

/**
 * Draws the image at a size Tesseract reads well (longest side 1800–3000 px; small photos are
 * enlarged so small address text is not lost), in grey with stretched contrast.
 */
function prepareCanvasForOCR(source, width, height) {
  const longest = Math.max(width, height) || 1;
  let scale = 1;
  if (longest > 3000) scale = 3000 / longest;
  else if (longest < 1800) scale = Math.min(2.5, 1800 / longest);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

  // Greyscale + contrast stretch (ignoring the darkest/lightest 1% of pixels)
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = image.data;
  const histogram = new Uint32Array(256);
  for (let i = 0; i < px.length; i += 4) {
    const grey = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    px[i] = grey;
    histogram[grey | 0] += 1;
  }
  const total = px.length / 4;
  let low = 0;
  let high = 255;
  for (let sum = histogram[0]; low < 254 && sum < total * 0.01; ) sum += histogram[++low];
  for (let sum = histogram[255]; high > low + 1 && sum < total * 0.01; ) sum += histogram[--high];
  const range = Math.max(1, high - low);
  for (let i = 0; i < px.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((px[i] - low) * 255) / range));
    px[i] = px[i + 1] = px[i + 2] = v;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------------------------------------
// PDF: read the real text if it has any, otherwise turn page 1 into an image
// ---------------------------------------------------------------------------------------------

async function loadPdfJs() {
  await loadScriptOnce(OCR_PDFJS_URL, 'pdfjsLib');
  pdfjsLib.GlobalWorkerOptions.workerSrc = OCR_PDFJS_WORKER_URL;
  return pdfjsLib;
}

/** Text lines of a PDF page ({ text, x, y, h }), split where there are wide gaps (table columns). */
async function pdfTextLines(page) {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items
    .filter((it) => it.str && it.str.trim())
    .map((it) => {
      const h = Math.max(4, Math.hypot(it.transform[2], it.transform[3]) || it.height || 10);
      return { text: it.str, x: it.transform[4], y: viewport.height - it.transform[5] - h, w: it.width, h };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  // Group into rows (same line), then split each row at wide gaps
  const rows = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= Math.max(2, it.h * 0.35));
    if (row) row.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  const lines = [];
  for (const row of rows.sort((a, b) => a.y - b.y)) {
    row.items.sort((a, b) => a.x - b.x);
    let current = null;
    for (const it of row.items) {
      const gap = current ? it.x - current.end : 0;
      if (current && gap <= Math.max(12, it.h * 1.5)) {
        current.text += (gap > it.h * 0.15 && !/\s$/.test(current.text) ? ' ' : '') + it.text;
        current.end = it.x + it.w;
        current.h = Math.max(current.h, it.h);
      } else {
        current = { text: it.text, x: it.x, y: row.y, h: it.h, end: it.x + it.w };
        lines.push(current);
      }
    }
  }
  return lines
    .map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), x: l.x, y: l.y, h: l.h }))
    .filter((l) => l.text);
}

async function renderPdfPage(page) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(4, 2400 / base.width);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

// ---------------------------------------------------------------------------------------------
// OCR → lines with positions
// ---------------------------------------------------------------------------------------------

/**
 * A scanned line rebuilt from its words. Logos, ® marks and stamps printed beside the text are
 * read as short junk "words" separated from the real text by a wide gap ("SL Chemmumaiahpeta…",
 * "o 44/9-4…"): those are dropped, and the line's size comes from its letters, not the logo.
 */
function lineFromWords(line, blockIndex) {
  let words = (line.words || []).filter((w) => w && w.bbox && String(w.text || '').trim());
  if (!words.length) {
    const text = String(line.text || '').replace(/\s+/g, ' ').trim();
    const b = line.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
    return text ? { text, x: b.x0, y: b.y0, h: Math.max(1, b.y1 - b.y0), block: blockIndex } : null;
  }
  const height = (w) => w.bbox.y1 - w.bbox.y0;
  const median = (list) => {
    const sorted = list.map(height).sort((a, b) => a - b);
    return Math.max(1, sorted[Math.floor(sorted.length / 2)]);
  };
  const medianHeight = median(words);
  const isJunk = (word, gap) => {
    const alnum = String(word.text).replace(/[^A-Za-z0-9]/g, '').length;
    if (alnum > 4 || /^\d{1,2}[.)]$/.test(word.text)) return false; // keep row numbers like "4."
    return gap > 1.5 * medianHeight || ((alnum <= 2 || word.confidence < 50) && gap > 0.8 * medianHeight);
  };
  while (words.length >= 2 && isJunk(words[0], words[1].bbox.x0 - words[0].bbox.x1)) words = words.slice(1);
  while (words.length >= 2) {
    const last = words[words.length - 1];
    if (!isJunk(last, last.bbox.x0 - words[words.length - 2].bbox.x1)) break;
    words = words.slice(0, -1);
  }
  const text = words.map((w) => String(w.text).trim()).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return {
    text,
    x: words[0].bbox.x0,
    y: Math.min(...words.map((w) => w.bbox.y0)),
    h: median(words),
    block: blockIndex,
    // average reading confidence (0-100): stamps, seals and borders read as junk score low
    confidence: words.reduce((sum, w) => sum + (Number(w.confidence) || 0), 0) / words.length,
  };
}

/** pageMode: '3' automatic layout (default), '6' one block of text. */
async function recognizeCanvas(canvas, pageMode = '3') {
  const worker = await withTimeout(
    getOCRWorker(),
    OCR_ENGINE_TIMEOUT_MS,
    'Downloading the scanner took too long. Please check the internet connection and try again.'
  );
  let result;
  try {
    if (worker.pageMode !== pageMode) {
      await worker.setParameters({ tessedit_pageseg_mode: pageMode });
      worker.pageMode = pageMode;
    }
    result = await withTimeout(
      worker.recognize(canvas, {}, { text: true, blocks: true }),
      OCR_SCAN_TIMEOUT_MS,
      'Scanning took too long. Please try a clearer photo, closer to the document.'
    );
  } catch (error) {
    await resetOCRWorker(); // a stuck engine is replaced next time
    throw error;
  }
  const data = result.data || {};
  const lines = [];
  (data.blocks || []).forEach((block, blockIndex) => {
    (block.paragraphs || []).forEach((paragraph) => {
      (paragraph.lines || []).forEach((line) => {
        const cleaned = lineFromWords(line, blockIndex);
        if (cleaned) lines.push(cleaned);
      });
    });
  });
  if (!lines.length && data.text) {
    data.text.split('\n').forEach((text, i) => {
      if (text.trim()) lines.push({ text: text.trim(), x: 0, y: i * 20, h: 20, block: 0 });
    });
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// GSTIN
// ---------------------------------------------------------------------------------------------

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARS.indexOf(first14[i]);
    if (value < 0) return null;
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

function isValidGSTIN(code) {
  return (
    /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(code) &&
    Number(code.slice(0, 2)) >= 1 &&
    Number(code.slice(0, 2)) <= 38 &&
    gstinCheckChar(code.slice(0, 14)) === code[14]
  );
}

const TO_DIGIT = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', T: '1', Z: '2', S: '5', B: '8', G: '6' };
const TO_LETTER = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G', 4: 'A' };

/** Fixes the usual OCR mix-ups (O/0, I/1, S/5, B/8, Z/2) using the GSTIN layout + check digit. */
function normalizeGSTIN(raw) {
  const code = String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (code.length !== 15) return '';
  const chars = code.split('');
  [0, 1, 7, 8, 9, 10].forEach((i) => (chars[i] = TO_DIGIT[chars[i]] || chars[i]));
  [2, 3, 4, 5, 6, 11].forEach((i) => (chars[i] = TO_LETTER[chars[i]] || chars[i]));
  if (chars[13] === '2') chars[13] = 'Z';

  // Positions 12 and 14 may be a digit or a letter: try the look-alikes until the check digit fits
  const options = (c) => [...new Set([c, TO_DIGIT[c], TO_LETTER[c]].filter(Boolean))];
  for (const c12 of options(chars[12])) {
    for (const c14 of options(chars[14])) {
      const candidate = chars.slice(0, 12).join('') + c12 + chars[13] + c14;
      if (isValidGSTIN(candidate)) return candidate;
    }
  }
  return '';
}

const GSTIN_LABEL_RE = /\b(gstin|gst\s*in|gst\s*no|gst\s*number|uin|registration\s*(number|no))\b[\s.:\-/=]*/i;

/** GSTIN layout only, without the check digit (used for a number printed next to a GSTIN label). */
function gstinByLayout(raw) {
  const code = String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 15);
  if (code.length !== 15) return '';
  const chars = code.split('');
  [0, 1, 7, 8, 9, 10].forEach((i) => (chars[i] = TO_DIGIT[chars[i]] || chars[i]));
  [2, 3, 4, 5, 6, 11].forEach((i) => (chars[i] = TO_LETTER[chars[i]] || chars[i]));
  if (chars[13] === '2') chars[13] = 'Z';
  const candidate = chars.join('');
  const state = Number(candidate.slice(0, 2));
  return /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(candidate) && state >= 1 && state <= 38 ? candidate : '';
}

/**
 * GSTINs in the text, with the line they were found on. `verified` ones pass the check digit;
 * an unverified one is only taken from right after a GSTIN / Registration Number label.
 */
function findGSTINs(lines) {
  const found = [];
  const seen = new Set();
  const add = (gstin, lineIndex, verified) => {
    if (!gstin || seen.has(gstin)) return;
    seen.add(gstin);
    found.push({ gstin, lineIndex, verified });
  };
  const consider = (raw, lineIndex) => {
    const clean = raw.replace(/[^A-Za-z0-9]/g, '');
    for (let i = 0; i + 15 <= clean.length; i++) add(normalizeGSTIN(clean.substr(i, 15)), lineIndex, true);
  };
  lines.forEach((line, index) => {
    const label = GSTIN_LABEL_RE.exec(line.text);
    const afterGstLabel = label ? line.text.slice(label.index + label[0].length) : '';
    if (label) consider(afterGstLabel, index);
    consider(line.text, index);
    if (label) add(gstinByLayout(afterGstLabel), index, false);
  });
  return found;
}

// ---------------------------------------------------------------------------------------------
// Name & address
// ---------------------------------------------------------------------------------------------

const STATES =
  'andhra\\s*pradesh|arunachal\\s*pradesh|assam|bihar|chhattisgarh|goa|gujarat|haryana|himachal\\s*pradesh|' +
  'jharkhand|karnataka|kerala|madhya\\s*pradesh|maharashtra|manipur|meghalaya|mizoram|nagaland|odisha|orissa|' +
  'punjab|rajasthan|sikkim|tamil\\s*nadu|telangana|tripura|uttar\\s*pradesh|uttarakhand|west\\s*bengal|delhi|' +
  'jammu|kashmir|ladakh|puducherry|pondicherry|chandigarh|andaman|lakshadweep|dadra|daman';
const STATE_RE = new RegExp(`\\b(${STATES})\\b`, 'i');
const PINCODE_RE = /\b[1-9]\d{2}\s?\d{3}\b/;
const ADDRESS_WORDS_RE =
  /\b(d\.?\s?no|h\.?\s?no|door|plot|flat|shop|floor|bldg|building|complex|road|rd|street|st|lane|cross|main|near|opp|opposite|beside|behind|nagar|colony|layout|sector|bazar|bazaar|market|village|vill|post|po|mandal|taluk|tehsil|dist|district|town|city|highway|nh|circle|junction|x\s?road|ward|area|estate|industrial|ida|phase)\b/i;
const PHONE_RE = /(\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b|\b0\d{2,4}[\s-]?\d{6,8}\b/;
const PHONE_PART_RE =
  /\b(ph(one)?|mob(ile)?|cell|tel|contact)\b\.?\s*(no\.?)?\s*[:.\-]?\s*|(\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b|\b0\d{2,4}[\s-]?\d{6,8}\b/gi;
const EMAIL_WEB_RE = /@|www\.|https?:|\.com\b|\.co\.in\b/i;
const NOT_A_NAME_RE =
  /\b(government\s*of\s*india|goods\s*and\s*services\s*tax|form\s*gst|reg\s*-?\s*0?6|registration|certificate|tax\s*invoice|invoice|original\s*for|duplicate|triplicate|bill\s*of\s*supply|estimate|quotation|receipt|cash\s*memo|gstin|uin|phone|mobile|cell|tel|e-?mail|website|date|dated|state\s*code|place\s*of\s*supply|place\s*of\s*business|particulars|description|qty|quantity|amount|hsn|sac|s\.?\s*no|annexure|details|signature|authori[sz]ed|proprietor|address|billed|bill\s*to|ship\s*to|consignee|buyer|seller|bank|ifsc|a\/c|account\s*no|legal\s*name|trade\s*name|if\s*any|name\s*of|state\s*name|constitution|liability|validity|type\s*of|approving|jurisdiction|thanks|thank\s*you)\b/i;
// Words that make a line very likely the business name
const BUSINESS_WORDS_RE =
  /\b(enterprises?|traders?|trading|agenc(y|ies)|industr(y|ies)|engineering|engineers?|works|stores?|motors?|automobiles?|autos?|hydraulics?|infra|infratech|infrastructure|projects?|constructions?|builders?|developers?|pvt|private|ltd|limited|llp|company|corporation|corp|associates|brothers|bros|sons|services|solutions|machinery|machineries|machines|equipments?|electricals?|electronics|hardwares?|steels?|metals?|marketing|distributors?|suppliers?|exports?|imports?|mills?|textiles?|foods?|transports?|logistics|travels|garage|workshop|mart|emporium|depot|agro|chemicals?|plastics?|pipes?|tools?|spares?)\b/i;

// Labels on GST certificates and bills, in order of preference for the customer name
const NAME_LABELS = [
  { kind: 'trade', re: /trade\s*name\s*(?:,?\s*if\s*any)?/i },
  { kind: 'legal', re: /legal\s*name(?:\s*of\s*(?:the\s*)?business)?/i },
  {
    kind: 'billed',
    re: /\b(?:billed\s*to|bill\s*to|buyer(?:\s*\(bill\s*to\))?|consignee(?:\s*\(ship\s*to\))?|customer(?:\s*name)?|party(?:\s*name)?|name\s*of\s*(?:the\s*)?(?:customer|buyer|party|recipient))\b/i,
  },
  { kind: 'ms', re: /\b(?:m\s*\/\s*s\.?|messrs\.?)/i },
];
const ADDRESS_LABEL_RE =
  /(?:address\s*of\s*(?:the\s*)?principal\s*place\s*of\s*business|principal\s*place\s*of\s*business|(?:billing\s*|registered\s*|office\s*|business\s*)?address)\b/i;
// A new numbered row ("5. Date of Liability") or another label/section: the value has ended
const BLOCK_STOP_RE =
  /^\s*\d{1,2}\s*[.)]\s+\S|\b(gstin|gst\s*no|uin|pan\s*(no)?\s*[:.]|state\s*code|state\s*name|kind\s*attn|contact\s*person|place\s*of\s*supply|phone|mobile|cell|ph\s*[:.]|tel\s*[:.]|e-?mail|date\s*of|period\s*of|type\s*of|constitution|particulars|approving|designation|jurisdiction|signature|ship\s*to|consignee|invoice\s*(no|date|number)|s\.?\s*no\b|description\s*of|hsn|sac\b|bank)/i;

function cleanText(text) {
  return String(text || '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\\/g, '/')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/[_~]{2,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function cleanAddressLine(line) {
  return cleanText(line)
    .replace(PHONE_PART_RE, ' ')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s:;,.\-–—]+/, '')
    .replace(/[\s:;,\-–—]+$/, '')
    .replace(/\s+,/g, ',')
    .replace(/,+/g, ',')
    .replace(/,(?=\S)/g, ', ')
    .trim();
}

function cleanName(name) {
  return cleanText(name)
    .replace(/^[\s:;,.\-–—]+/, '')
    .replace(/^(?:m\s*\/\s*s\.?|messrs\.?)\s*/i, '')
    .replace(/[\s:;,\-–—]+$/, '')
    .trim();
}

const isOwnText = (text) =>
  OCR_OWN_TEXT.test(text) || text.replace(/[^A-Z0-9]/gi, '').toUpperCase().includes(OCR_OWN_GSTIN);

function looksLikeName(text) {
  const t = cleanName(text);
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  return (
    t.length >= 3 &&
    t.length <= 70 &&
    letters >= 3 &&
    letters >= t.replace(/\s/g, '').length * 0.6 &&
    !NOT_A_NAME_RE.test(t) &&
    !PHONE_RE.test(t) &&
    !EMAIL_WEB_RE.test(t) &&
    !isOwnText(t)
  );
}

function looksLikeAddress(text) {
  const t = cleanText(text);
  return (
    t.length >= 4 &&
    !isOwnText(t) &&
    !EMAIL_WEB_RE.test(t) &&
    !/\b(gstin|gst\s*no|uin)\b/i.test(t) &&
    (PINCODE_RE.test(t) || STATE_RE.test(t) || ADDRESS_WORDS_RE.test(t) || /\d+\s*[-/]\s*\d+/.test(t))
  );
}

/** Text after a label on the same line ("Legal Name : ABC TRADERS" → "ABC TRADERS"). */
function afterLabel(text, labelRe) {
  const match = labelRe.exec(text);
  if (!match) return '';
  return text
    .slice(match.index + match[0].length)
    .replace(/^[\s:;.\-–—=]+/, '')
    .trim();
}

/**
 * The lines that continue a value: next lines in the same column (same OCR block; for PDFs a
 * similar left edge), close below each other, until a new row/label starts.
 */
function followingLines(lines, index, max, allowRight = false) {
  const start = lines[index];
  const result = [];
  let previous = start;
  for (let i = index + 1; i < lines.length && result.length < max; i++) {
    const line = lines[i];
    if (line.y < previous.y + previous.h * 0.3) continue; // same row or higher (another column)
    if (line.block !== undefined && start.block !== undefined && line.block !== start.block) continue;
    const gap = line.y - (previous.y + previous.h);
    if (gap > Math.max(previous.h, start.h) * 2.2) break;
    const leftOfColumn = line.x < start.x - Math.max(30, start.h * 3);
    if (leftOfColumn) {
      // Another column's text on this row: a new numbered row/label ends the value, other text is skipped
      if (BLOCK_STOP_RE.test(line.text)) break;
      continue;
    }
    // A column further right (unless the value started after a label on the same line, so its
    // continuation lines sit under the value, to the right of the label)
    if (!allowRight && line.x > start.x + Math.max(60, start.h * 6)) continue;
    if (BLOCK_STOP_RE.test(line.text) || isOwnText(line.text)) break;
    result.push(line);
    previous = line;
  }
  return result;
}

/**
 * Where a label's value can be:
 *   inline  — after the label on the same line ("Legal Name: ABC TRADERS")
 *   sameRow — in the next column on the same row (table layout of the GST certificate PDF),
 *             with the lines that continue it
 *   below   — on the lines under the label ("Billed To:" then the name and address)
 */
function labelValue(lines, index, labelRe, max) {
  const label = lines[index];
  let inline = afterLabel(label.text, labelRe);
  // a label that wrapped mid-way leaves words like "of Principal Place" behind
  for (let previous = null; previous !== inline; ) {
    previous = inline;
    inline = inline.replace(/^(?:of|the|principal|place|business|if|any)\b[\s,:.\-]*/i, '');
  }
  const sameRowLine = lines
    .filter(
      (l, i) =>
        i !== index &&
        Math.abs(l.y - label.y) <= Math.max(3, label.h * 0.6) &&
        l.x > label.x + 20 &&
        !BLOCK_STOP_RE.test(l.text)
    )
    .sort((a, b) => a.x - b.x)[0];
  const hasInline = inline.length > 1;
  return {
    inline: hasInline ? inline : '',
    sameRow: sameRowLine ? [sameRowLine, ...followingLines(lines, lines.indexOf(sameRowLine), max - 1)] : [],
    below: followingLines(lines, index, max, hasInline),
  };
}

/**
 * Address lines for the 3 boxes: kept as printed when they fit (up to 3 lines of ≤ 50 characters),
 * otherwise re-split into lines of about 45 characters at commas.
 */
function splitAddress(parts) {
  const cleaned = parts.map(cleanAddressLine).filter(Boolean);
  const asPrinted = cleaned.filter((p, i) => cleaned.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i);
  if (asPrinted.length <= 3 && asPrinted.every((p) => p.length <= 50)) return asPrinted;

  const pieces = cleaned
    .join(', ')
    .split(/\s*,\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const unique = pieces.filter((p, i) => pieces.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i);
  const lines = [];
  let current = '';
  for (const piece of unique) {
    const next = current ? `${current}, ${piece}` : piece;
    if (current && next.length > 45 && lines.length < 2) {
      lines.push(current);
      current = piece;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

/** Finds the customer's name, address lines and GSTIN in the scanned lines. */
function parseScannedLines(rawLines) {
  const lines = rawLines
    .map((l) => ({ ...l, text: cleanText(l.text) }))
    // junk read from stamps, seals and borders has a very low reading confidence
    .filter((l) => l.text && l.text.length >= 2 && (l.confidence === undefined || l.confidence >= 40));
  const result = { gstin: '', gstinUnverified: false, name: '', address: [], kind: 'other' };

  const isCertificate = lines.some((l) =>
    /reg\s*-?\s*0?6|registration\s*certificate|principal\s*place\s*of\s*business|legal\s*name/i.test(l.text)
  );
  result.kind = isCertificate ? 'gst-certificate' : 'other';

  // ---- GSTIN (never this business's own) ----
  const billedIndex = lines.findIndex((l) => NAME_LABELS[2].re.test(l.text));
  const allGstins = findGSTINs(lines).filter((g) => g.gstin !== OCR_OWN_GSTIN);
  const verified = allGstins.filter((g) => g.verified);
  const gstins = verified.length ? verified : allGstins;
  if (gstins.length) {
    // On a bill, prefer the GSTIN in the "Billed to / Buyer" section
    const afterBilled = billedIndex >= 0 ? gstins.find((g) => g.lineIndex >= billedIndex) : null;
    const chosenGstin = afterBilled || gstins[0];
    result.gstin = chosenGstin.gstin;
    result.gstinUnverified = !chosenGstin.verified;
  }

  // ---- Name: labelled first (trade name > legal name > billed to > M/s) ----
  const labelled = {};
  lines.forEach((line, index) => {
    for (const label of NAME_LABELS) {
      if (labelled[label.kind] || !label.re.test(line.text)) continue;
      const v = labelValue(lines, index, label.re, 2);
      const options = [
        ...(v.inline ? [{ text: v.inline, line }] : []),
        ...v.sameRow.map((l) => ({ text: l.text, line: l })),
        ...v.below.map((l) => ({ text: l.text, line: l })),
      ];
      const value = options.find((o) => looksLikeName(o.text));
      if (value) labelled[label.kind] = { kind: label.kind, value: cleanName(value.text), line: value.line };
    }
  });
  const chosen = labelled.trade || labelled.legal || labelled.billed || labelled.ms;
  if (chosen) result.name = chosen.value;

  // ---- Address ----
  let addressParts = [];
  const addressIndex = lines.findIndex(
    (l) => ADDRESS_LABEL_RE.test(l.text) && !/e-?mail\s*address|address\s*line/i.test(l.text)
  );
  const fromAddressLabel = () => {
    const v = labelValue(lines, addressIndex, ADDRESS_LABEL_RE, 5);
    const found = (
      v.inline ? [v.inline, ...v.below.map((l) => l.text)] : (v.sameRow.length ? v.sameRow : v.below).map((l) => l.text)
    )
      // the rest of a wrapped label read into the value ("of Business Lucknow, ...")
      .map((t) =>
        t
          .replace(/^\s*of\s+(?:the\s+)?(?:principal\s+place\s+of\s+)?business\b[\s,:.|~\-]*/i, '')
          .replace(/^\s*(?:of\s+)?principal\s+place(?:\s+of)?(?:\s+business)?\b[\s,:.|~\-]*/i, '')
          .trim()
      )
      .filter((t) => t && !isOwnText(t));
    // An Indian address ends with the PIN code / state: anything after it is something else
    const lastPin = found.map((t) => PINCODE_RE.test(t) || STATE_RE.test(t)).lastIndexOf(true);
    return lastPin >= 0 ? found.slice(0, lastPin + 1) : found;
  };

  if (isCertificate && addressIndex >= 0) {
    addressParts = fromAddressLabel();
  } else if (labelled.billed) {
    // The lines under the customer's name in the "Billed to / Buyer" section
    const from = lines.indexOf(labelled.billed.line);
    // (a town name alone on a line, like "MARKAPUR", is part of it too)
    addressParts = followingLines(lines, from, 4).map((l) => l.text);
  } else if (addressIndex >= 0) {
    addressParts = fromAddressLabel();
  }

  // ---- Fallbacks for visiting cards, letterheads and bills without labels ----
  let nameLineIndex = -1;
  if (!result.name) {
    // Near the top: big text with business words (Enterprises, Traders, Pvt Ltd...) wins;
    // lines with commas or numbers are more likely address lines
    const candidates = lines
      .map((l, i) => ({ ...l, i }))
      .filter((l) => l.i < Math.max(6, lines.length * 0.6) && looksLikeName(l.text) && !looksLikeAddress(l.text));
    if (candidates.length) {
      const tallest = Math.max(...candidates.map((c) => c.h || 1));
      const score = (c) => {
        const t = cleanName(c.text);
        const letters = t.replace(/[^A-Za-z]/g, '');
        const upperShare = letters.replace(/[^A-Z]/g, '').length / (letters.length || 1);
        return (
          ((c.h || 1) / tallest) * 2 +
          (BUSINESS_WORDS_RE.test(t) ? 2 : 0) +
          (upperShare > 0.8 ? 0.5 : 0) -
          (t.match(/,/g) || []).length * 0.8 -
          (/\d/.test(t) ? 1 : 0) -
          c.i * 0.05
        );
      };
      const best = candidates.reduce((a, b) => (score(b) > score(a) ? b : a));
      result.name = cleanName(best.text);
      nameLineIndex = best.i;
    }
  }

  // An address line, more loosely: also "Chemmumaiahpeta, Kadapa,YSR," (commas/numbers, no keywords)
  const looseAddress = (t) =>
    looksLikeAddress(t) ||
    (!isOwnText(t) &&
      !EMAIL_WEB_RE.test(t) &&
      !BLOCK_STOP_RE.test(t) &&
      !BUSINESS_WORDS_RE.test(t) &&
      (/,/.test(t) || /\d/.test(t)));
  const isPinOrState = (t) => PINCODE_RE.test(t) || STATE_RE.test(t);

  if (!addressParts.length && nameLineIndex >= 0) {
    // Letterheads / bill headers / cards: the lines under the name, down to the PIN code or state
    const block = followingLines(lines, nameLineIndex, 5).map((l) => l.text);
    while (block.length && !looseAddress(block[0])) block.shift(); // a tagline under the name
    const lastPin = block.map(isPinOrState).lastIndexOf(true);
    if (lastPin >= 0) addressParts = block.slice(0, lastPin + 1).filter(looseAddress);
  }
  if (!addressParts.length) {
    const pinIndex = lines.findIndex((l) => isPinOrState(l.text) && looksLikeAddress(l.text));
    if (pinIndex >= 0) {
      const group = [lines[pinIndex].text];
      for (let i = pinIndex - 1; i >= 0 && group.length < 3; i--) {
        const t = lines[i].text;
        if (!looseAddress(t) || cleanName(t) === result.name) break;
        group.unshift(t);
      }
      addressParts = group;
    }
  }

  result.address = splitAddress(addressParts.filter((t) => !isOwnText(t)));
  return result;
}

// ---------------------------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------------------------

async function scanFileForCustomer(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (/heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name)) {
    throw new Error('HEIC photos cannot be read here. Please take the photo with the Camera button or use a JPG.');
  }
  if (!isPdf && file.type && !file.type.startsWith('image/')) {
    throw new Error('Please choose a photo or a PDF.');
  }

  let lines = null;
  let canvas = null;
  if (isPdf) {
    const pdfjs = await withTimeout(loadPdfJs(), 60000, 'Could not download the PDF reader. Check the internet connection.');
    // isEvalSupported: false — a crafted PDF font cannot run code on this page (pdf.js CVE-2024-4367)
    const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
    const page = await pdf.getPage(1);
    const textLines = await pdfTextLines(page);
    if (textLines.map((l) => l.text).join('').length >= 40) {
      lines = textLines; // real text: exact, no scanning needed
    } else {
      setOCRStatus('Converting the PDF page to an image...', 'loading');
      const rendered = await renderPdfPage(page);
      canvas = prepareCanvasForOCR(rendered, rendered.width, rendered.height);
    }
  } else {
    const img = await loadImage(file);
    canvas = prepareCanvasForOCR(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  }

  const previewEl = document.getElementById('ocr-preview');
  const previewImg = document.getElementById('ocr-preview-img');
  if (previewEl && previewImg) {
    if (canvas) {
      previewImg.src = canvas.toDataURL('image/jpeg', 0.6);
      previewEl.style.display = 'block';
    } else {
      previewEl.style.display = 'none';
    }
  }

  if (!lines) {
    setOCRStatus('Starting scanner (the first time may take 10-30 seconds)...', 'loading');
    lines = await recognizeCanvas(canvas, '3');
    let parsed = parseScannedLines(lines);
    // Name or address missing: read once more as one block of text and keep the better result
    if (!parsed.name || !parsed.address.length) {
      setOCRStatus('Reading again in another way...', 'loading');
      const secondLines = await recognizeCanvas(canvas, '6');
      const secondParsed = parseScannedLines(secondLines);
      const score = (p) => (p.name ? 2 : 0) + p.address.length + (p.gstin ? (p.gstinUnverified ? 0.5 : 1) : 0);
      if (score(secondParsed) > score(parsed)) {
        lines = secondLines;
        parsed = secondParsed;
      }
    }
    return { lines, parsed, fromPdfText: false };
  }
  return { lines, parsed: parseScannedLines(lines), fromPdfText: true };
}

async function onOCRFileSelected(input) {
  const file = input.files && input.files[0];
  if (!file || ocrBusy) return;
  ocrBusy = true;
  setOCRButtonsDisabled(true);
  showOCRRawText('');
  ocrProgressHandler = (m) => {
    const text = describeOCRProgress(m);
    if (text) setOCRStatus(text, 'loading');
  };

  try {
    setOCRStatus(`Selected: **${file.name}** (${Math.round(file.size / 1024)} KB)\nPreparing...`, 'loading');
    const { lines, parsed } = await scanFileForCustomer(file);

    const rawText = lines.map((l) => l.text).join('\n');
    showOCRRawText(rawText);
    if (!rawText.trim()) {
      setOCRStatus('Could not read any text. Please take a clear, well-lit photo, straight above the document.', 'warning');
      return;
    }

    fillFieldsFromOCR(parsed);

    const summary = [];
    if (parsed.name) summary.push(`Name: **${parsed.name}**`);
    if (parsed.gstin) summary.push(`GSTIN: **${parsed.gstin}**`);
    if (parsed.address.length) summary.push(`Address: ${parsed.address.length} line(s)`);
    if (summary.length) {
      const gstinWarning = parsed.gstinUnverified
        ? "\n⚠ The GSTIN's last character (check digit) does not match the rest: please compare it with the document."
        : '';
      setOCRStatus(
        `Filled in: ${summary.join(' | ')}${gstinWarning}\nPlease check the details. Anything missing can be copied from "Show scanned text".`,
        parsed.gstinUnverified ? 'warning' : 'success'
      );
    } else {
      setOCRStatus(
        'Text was read, but no name, address or GSTIN was recognised. Use "Show scanned text" to copy the details.',
        'warning'
      );
    }
  } catch (err) {
    console.error('OCR error:', err);
    setOCRStatus(
      `Scan failed: ${err && err.message ? err.message : 'could not read this file'}\nYou can type the details instead.`,
      'error'
    );
  } finally {
    ocrProgressHandler = null;
    ocrBusy = false;
    setOCRButtonsDisabled(false);
    input.value = '';
  }
}

// ---------------------------------------------------------------------------------------------
// Fill the form
// ---------------------------------------------------------------------------------------------

const normalizeName = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function fillFieldsFromOCR(parsed) {
  if (typeof isEditingMode !== 'undefined' && isEditingMode) {
    alert('This invoice is being edited, so its customer cannot be changed. Tap "New Invoice" to scan for a new invoice.');
    return;
  }
  const dropdown = document.getElementById('customer-dropdown');
  const nameInput = document.getElementById('customer-name');
  // All the app's customers: a scanned GSTIN/name may belong to a ledger customer not in the invoice list
  const list = typeof allCustomers !== 'undefined' ? allCustomers : [];

  // 1. Existing customer? Match by GSTIN first, then by name
  let match = parsed.gstin ? list.find((c) => (c.gstin || '').toUpperCase() === parsed.gstin) : null;
  if (!match && parsed.name) {
    const wanted = normalizeName(parsed.name);
    match = list.find((c) => normalizeName(c.name) === wanted);
  }

  if (match) {
    if (typeof ensureCustomerOption === 'function') ensureCustomerOption(match.id);
    dropdown.value = match.id;
    nameInput.style.display = 'none';
    if (typeof fillCustomerData === 'function') fillCustomerData(match.id);
  } else if (parsed.name || parsed.gstin || parsed.address.length) {
    if (dropdown.value !== 'new') {
      dropdown.value = 'new';
      if (typeof clearCustomerFields === 'function') clearCustomerFields();
    }
    nameInput.style.display = 'block';
    if (parsed.name) nameInput.value = parsed.name;
  }

  // 2. Scanned address and GSTIN (only where something was found)
  if (parsed.address.length) {
    ['customer-address1', 'customer-address2', 'customer-address3'].forEach((id, i) => {
      document.getElementById(id).value = parsed.address[i] || '';
    });
  }
  if (parsed.gstin) document.getElementById('customer-gstin').value = parsed.gstin;

  if (typeof recalculate === 'function') recalculate();
  if (typeof updateTaxColumns === 'function') updateTaxColumns();
}
