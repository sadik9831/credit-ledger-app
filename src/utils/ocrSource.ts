/**
 * Reading a photo of a bill with Tesseract (the free scanner the GST invoice website also uses).
 * The engine and language data ship with the app. Words and their positions come
 * back in the same shape as a PDF's text (RawPdfPage), so the same bill reader works on them.
 */

/**
 * Plain JavaScript for a page where tesseract.js is loaded (a hidden web view on the phone, the
 * browser on the web): `readImageText(dataUrl, psm)` → [{ page: 1, items: [{ s, x, y, w, h }] }].
 * The photo is drawn at a size Tesseract reads well (target longest side 2000–2400 px), in grey with
 * stretched contrast, dark heading rows turned light. y grows upwards, as in a PDF.
 */
export const READ_IMAGE_TEXT_JS = `
function prepareCanvasForOCR(source, width, height) {
  var longest = Math.max(width, height) || 1;
  var scale = 1;
  if (longest > 2400) scale = 2400 / longest;
  else if (longest < 2000) scale = Math.min(2.5, 2000 / longest);
  var canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  var ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  var image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  var px = image.data;
  var histogram = new Uint32Array(256);
  for (var i = 0; i < px.length; i += 4) {
    var grey = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    px[i] = grey;
    histogram[grey | 0] += 1;
  }
  var total = px.length / 4;
  var low = 0, high = 255, sum;
  for (sum = histogram[0]; low < 254 && sum < total * 0.01; ) sum += histogram[++low];
  for (sum = histogram[255]; high > low + 1 && sum < total * 0.01; ) sum += histogram[--high];
  var range = Math.max(1, high - low);
  var W = canvas.width, H = canvas.height;
  var grey = new Uint8ClampedArray(W * H);
  for (var j = 0, k = 0; j < px.length; j += 4, k++) {
    grey[k] = Math.max(0, Math.min(255, ((px[j] - low) * 255) / range));
  }
  // A dark heading row with light letters (white on black / blue) is not read by Tesseract:
  // where most of the area around a pixel is dark, the pixel is turned over (dark text on
  // light). The area is a few letters wide and a little taller than a letter, so all of a
  // letter gets the same answer.
  var integral = new Uint32Array((W + 1) * (H + 1));
  for (var y = 0; y < H; y++) {
    var rowDark = 0;
    for (var x = 0; x < W; x++) {
      if (grey[y * W + x] < 96) rowDark += 1;
      integral[(y + 1) * (W + 1) + x + 1] = integral[y * (W + 1) + x + 1] + rowDark;
    }
  }
  var rx = Math.max(10, Math.round(W * 0.03));
  var ry = Math.max(4, Math.round(H * 0.009));
  for (var y2 = 0; y2 < H; y2++) {
    var top = Math.max(0, y2 - ry), bottom = Math.min(H, y2 + ry + 1);
    // A full-width dark table heading can have dense white letters. Invert
    // the whole band consistently, including the spaces inside each letter.
    var darkRow = integral[(y2 + 1) * (W + 1) + W] - integral[y2 * (W + 1) + W] > W * 0.55;
    for (var x2 = 0; x2 < W; x2++) {
      var left = Math.max(0, x2 - rx), right = Math.min(W, x2 + rx + 1);
      var area = (bottom - top) * (right - left);
      var dark = integral[bottom * (W + 1) + right] - integral[top * (W + 1) + right] - integral[bottom * (W + 1) + left] + integral[top * (W + 1) + left];
      var value = grey[y2 * W + x2];
      if (darkRow ? dark > area * 0.28 : dark > area * 0.6) value = 255 - value;
      var p = (y2 * W + x2) * 4;
      px[p] = px[p + 1] = px[p + 2] = value;
    }
  }
  // A ruled table can turn an entire row into one connected shape. Remove long
  // straight strokes on the OCR copy only. Detect both axes before erasing any
  // intersections, and leave short dashes and individual glyphs alone.
  var rules = grey.fill(0); // reuse the contrast buffer on memory-limited phones
  function markRules(rows, length, rowStep, step) {
    var minimum = Math.max(80, Math.round(length * 0.1));
    for (var row = 0; row < rows; row++) {
      var start = 0, base = row * rowStep;
      for (var pos = 0; pos <= length; pos++) {
        if (pos < length && px[(base + pos * step) * 4] < 210) continue;
        if (pos - start >= minimum) {
          for (var t = start; t < pos; t++) rules[base + t * step] = 1;
        }
        start = pos + 1;
      }
    }
  }
  markRules(H, W, W, 1);
  markRules(W, H, 1, W);
  for (var n = 0; n < rules.length; n++) {
    if (rules[n]) px[n * 4] = px[n * 4 + 1] = px[n * 4 + 2] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function loadImageFrom(dataUrl) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error('BAD_IMAGE')); };
    img.src = dataUrl;
  });
}

/** A smaller copy of the photo to keep with the entry: longest side 1600 px, JPEG under ~600 KB. */
function smallImageCopy(img) {
  var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  var scale = Math.min(1, 1600 / Math.max(w, h, 1));
  var canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  var quality = 0.6;
  var out = canvas.toDataURL('image/jpeg', quality);
  while (out.length > 800000 && quality > 0.2) {
    quality -= 0.15;
    out = canvas.toDataURL('image/jpeg', quality);
  }
  return out;
}

var ocrWorkerPromise = null;
var ocrCanvas = null;
function startWorker() {
  var model = atob(document.getElementById('english').textContent.trim());
  var bytes = new Uint8Array(model.length);
  for (var i = 0; i < model.length; i++) bytes[i] = model.charCodeAt(i);
  var url = URL.createObjectURL(new Blob([bytes]));
  return Tesseract.createWorker('eng', 1, {
    workerPath: workerUrl,
    workerBlobURL: false,
    // Tesseract appends /eng.traineddata.gz. Keep it in the URL fragment
    // so the worker fetches the exact local model blob.
    langPath: url + '#',
    cacheMethod: 'none',
    errorHandler: fail,
    logger: function (event) {
      if (event.status === 'recognizing text') {
        send({ progress: Math.round(event.progress * 100) });
      }
    }
  });
}
/**
 * psm: Tesseract's page mode. '6' (one block: table rows read across) first; '11' (loose words)
 * reads some tables better, so a second reading uses it (the prepared picture is kept).
 */
async function readImageText(dataUrl, psm, wantSmall) {
  if (!window.Tesseract) throw new Error('NO_TESSERACT');
  if (!ocrWorkerPromise) ocrWorkerPromise = startWorker();
  if (!ocrCanvas) {
    var img = await loadImageFrom(dataUrl);
    if (wantSmall) {
      try { send({ small: await smallImageCopy(img) }); } catch (e) {}
    }
    ocrCanvas = prepareCanvasForOCR(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  }
  var worker = await ocrWorkerPromise;
  await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: String(psm || '6') });
  var result = await worker.recognize(ocrCanvas, {}, { text: false, blocks: true, hocr: false, tsv: false });
  var data = result.data || {};
  var items = [];
  (data.blocks || []).forEach(function (block) {
    (block.paragraphs || []).forEach(function (paragraph) {
      (paragraph.lines || []).forEach(function (line) {
        (line.words || []).forEach(function (word) {
          // Table borders read as | [ ] are not words. Words Tesseract is unsure of are kept (bold
          // names often are); a lone unsure mark is not.
          var text = String(word.text || '').replace(/^[|\\[\\]{}]+|[|\\[\\]{}]+$/g, '').trim();
          if (!text || !word.bbox) return;
          if ((word.confidence || 0) < 30 && !/[a-z0-9]/i.test(text)) return;
          var b = word.bbox;
          items.push({ s: text, x: b.x0, y: -((b.y0 + b.y1) / 2), w: b.x1 - b.x0, h: Math.max(1, b.y1 - b.y0) });
        });
      });
    });
  });
  return [{ page: 1, items: items }];
}
`;
