/**
 * Reading a vendor's bill from a PDF made by billing software (Tally, Vyapar, Busy, myBillBook…):
 * the PDF's text with its positions → bill no, date, items, GST and total. Pure logic: the text
 * comes from PDF.js, or for a photo of a bill from Tesseract,
 * which gives the words with their positions in the same shape.
 *
 * Items are found under the table heading (Description / Qty / Rate / Amount …): each number is
 * put in the column whose heading is right above it. Without a heading, a line counts as an item
 * when it has a quantity, a rate and an amount that multiply out.
 */
import {
  DEFAULT_GST_RATE,
  GREASE_GROUP,
  HOSE_BRAND,
  HOSE_GROUP,
  LUBRICANT_GROUPS,
  OTHERS_GROUP,
  foldText,
  groupPackKind,
  guessGroup,
  itemNameKey,
  lubricantPack,
  normalizeGroup,
  packOf,
  round2,
  round3,
  sellPack,
  tidyItemName,
  unitChoices,
  type StockItem,
  type StockUnit,
} from './stock';

// ---------------------------------------------------------------------------------------------
// PDF text → lines and cells
// ---------------------------------------------------------------------------------------------

/** One piece of text in the PDF (pdf.js text item): x/y of its start, width and font height. */
export interface RawPdfItem {
  s: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RawPdfPage {
  page: number;
  items: RawPdfItem[];
}

/** Text standing together on a line (a table cell): from x to end. */
export interface PdfCell {
  text: string;
  x: number;
  end: number;
}

export interface PdfLine {
  page: number;
  y: number;
  cells: PdfCell[];
  text: string;
}

/** Pieces of text on the same height make a line; pieces close together on it make a cell. */
export function groupPdfLines(pages: RawPdfPage[]): PdfLine[] {
  const lines: PdfLine[] = [];
  for (const page of pages) {
    const items = page.items
      .filter((i) => i && typeof i.s === 'string' && i.s.trim())
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: { y: number; h: number; items: RawPdfItem[] }[] = [];
    for (const item of items) {
      const h = item.h > 0 ? item.h : 8;
      const row = rows.find((r) => Math.abs(r.y - item.y) <= Math.max(1.5, Math.min(h, r.h) * 0.45));
      if (row) row.items.push(item);
      else rows.push({ y: item.y, h, items: [item] });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      const cells: PdfCell[] = [];
      for (const item of row.items.sort((a, b) => a.x - b.x)) {
        const h = item.h > 0 ? item.h : 8;
        const width = item.w > 0 ? item.w : item.s.length * h * 0.5;
        const last = cells[cells.length - 1];
        const gap = last ? item.x - last.end : Infinity;
        if (last && gap <= h * 0.6) {
          last.text += (gap > h * 0.12 && !last.text.endsWith(' ') && !item.s.startsWith(' ') ? ' ' : '') + item.s;
          last.end = Math.max(last.end, item.x + width);
        } else {
          cells.push({ text: item.s, x: item.x, end: item.x + width });
        }
      }
      const kept = cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() })).filter((c) => c.text);
      if (kept.length) lines.push({ page: page.page, y: row.y, cells: kept, text: kept.map((c) => c.text).join('  ') });
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Numbers, units, dates
// ---------------------------------------------------------------------------------------------

const UNIT_WORDS: [RegExp, StockUnit][] = [
  [/^(m|mt|mtr|mtrs|mts|meter|meters|metre|metres|rmt)$/i, 'm'],
  [/^(ft|fts|feet|feets|foot)$/i, 'ft'],
  [/^(nos?|pcs?|pieces?|piece|ea|each|units?|qty)$/i, 'pcs'],
  [/^(kg|kgs|kilo|kilos)$/i, 'kg'],
  [/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/i, 'l'],
  [/^(set|sets)$/i, 'set'],
  [/^(box|boxes|bx)$/i, 'box'],
  [/^bags?$/i, 'bag'],
  [/^tins?$/i, 'tin'],
  [/^(packs?|packets?|pkts?|pks?)$/i, 'pack'],
];

/** "MTR" → 'm', "Nos" → 'pcs' (undefined when it is not a unit). */
export function unitFromWord(word?: string): StockUnit | undefined {
  const w = (word || '').replace(/[.\s]/g, '');
  return UNIT_WORDS.find(([re]) => re.test(w))?.[1];
}

interface CellNumber {
  value: number;
  percent: boolean;
  unit?: StockUnit;
}

const NUMBER_IN_TEXT = /(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(%)?\s*([a-z]{1,7}\.?)?/gi;

/** Numbers in a cell: "1,250.00" → 1250, "18%" (percent), "10.000 MTR" (with its unit). */
export function cellNumbers(text: string): CellNumber[] {
  const out: CellNumber[] = [];
  for (const m of text.matchAll(NUMBER_IN_TEXT)) {
    const value = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    out.push({ value, percent: !!m[2], unit: unitFromWord(m[3]) });
  }
  return out;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function makeDate(day: number, month: number, year: number): Date | undefined {
  const y = year < 100 ? 2000 + year : year;
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31 && y >= 2000 && y <= 2100)) return undefined;
  const date = new Date(y, month - 1, day, 12, 0, 0);
  return date.getMonth() === month - 1 ? date : undefined;
}

/** First date in a text: 12/11/2026, 12-11-26, 12.11.2026, 12-Nov-2026, 12 Nov 2026, 2026-11-12. */
export function findDate(text: string): Date | undefined {
  let m = text.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return makeDate(Number(m[3]), Number(m[2]), Number(m[1]));
  m = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/);
  if (m) return makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?[-\s/.]*([a-z]{3,9})[-\s/.,]*(\d{4}|\d{2})\b/i);
  if (m && MONTHS[m[2].slice(0, 4).toLowerCase()] !== undefined) {
    return makeDate(Number(m[1]), MONTHS[m[2].slice(0, 4).toLowerCase()], Number(m[3]));
  }
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()] !== undefined) {
    return makeDate(Number(m[1]), MONTHS[m[2].slice(0, 3).toLowerCase()], Number(m[3]));
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// The bill
// ---------------------------------------------------------------------------------------------

export interface ParsedBillItem {
  /** As printed on the bill */
  name: string;
  hsn?: string;
  /** In `unit` (as on the bill) */
  qty: number;
  unit?: StockUnit;
  /** Per bill unit, before GST (after any discount) */
  rate: number;
  /** qty × rate, before GST */
  amount: number;
  gstRate?: number;
  /**
   * The same line by weight / length when the bill also gives it ("10 buckets, Total Kg 180,
   * ₹150 / kg"): used for a stock item counted in that unit.
   */
  alt?: { qty: number; unit?: StockUnit; rate: number };
}

export interface ParsedBill {
  billNo?: string;
  date?: Date;
  items: ParsedBillItem[];
  /** Items before GST */
  subtotal?: number;
  gstRate?: number;
  tax?: number;
  /** Bill total with GST (as printed) */
  total?: number;
  /** false: the PDF has no text (a scan or photo) */
  hasText: boolean;
}

type Column = 'sno' | 'name' | 'hsn' | 'qty' | 'qtyTotal' | 'unit' | 'rate' | 'disc' | 'gst' | 'amount';

const HEADINGS: [Column, RegExp][] = [
  ['sno', /^(s\.?\s?no\.?|sl\.?\s?no\.?|sr\.?\s?no\.?|#|no\.?)$/i],
  ['hsn', /^(hsn|sac|hsn\s*\/\s*sac|hsn\s*code|hsn\s*\/\s*sac\s*code)\b/i],
  ['qty', /^(qty|qnty|quantity|qty\.)\b/i],
  ['unit', /^(per|unit|units|uom)\.?$/i],
  ['rate', /^(rate|price|unit\s*price|price\s*\/\s*unit|rate\s*\/\s*unit|mrp)\b/i],
  ['disc', /^(disc|discount)\b/i],
  ['gst', /^(gst|igst|tax|gst\s*%|gst\s*rate|tax\s*%|tax\s*rate)\b/i],
  // "Total Kg", "Total Qty", "Weight": the quantity in another unit, not an amount
  ['qtyTotal', /^(total\s*(kg|kgs|qty|quantity|weight|wt|ltrs?|litres?|liters?|nos|pcs|mtrs?|m|ft|feet)|weight|net\s*wt|wt)\b/i],
  ['amount', /^(amount|amt|value|taxable|total|net\s*amount)\b/i],
  ['name', /^(description|particulars|items?|products?|goods|item\s*name|name\s*of)/i],
];

/** A heading cell's column (a cell can say "Description of Goods", "Qty.", "Amount (₹)"). */
function headingColumn(text: string): Column | undefined {
  const t = text.trim();
  return HEADINGS.find(([, re]) => re.test(t))?.[0];
}

interface HeaderColumn {
  col: Column;
  x: number;
  end: number;
  /** "Total Kg" → kg */
  unit?: StockUnit;
}

/** The items table heading: a line with a description column and a qty / rate / amount column. */
function findHeader(lines: PdfLine[]): { index: number; columns: HeaderColumn[] } | undefined {
  for (let i = 0; i < lines.length; i++) {
    const columns: HeaderColumn[] = [];
    for (const cell of lines[i].cells) {
      const col = headingColumn(cell.text);
      // The first "amount"-like column is kept when a bill has two ("Taxable" and "Total")
      if (col && !(col === 'amount' && columns.some((c) => c.col === 'amount'))) {
        const unit = col === 'qtyTotal' ? unitFromWord(cell.text.trim().split(/\s+/).pop()) : undefined;
        columns.push({ col, x: cell.x, end: cell.end, ...(unit ? { unit } : {}) });
      }
    }
    const has = (c: Column) => columns.some((h) => h.col === c);
    if (has('name') && (has('qty') || has('rate')) && (has('amount') || has('rate')) && columns.length >= 3) {
      return { index: i, columns };
    }
  }
  return undefined;
}

/** The heading column a cell stands under (overlapping it most, else the nearest). */
function columnOf(cell: PdfCell, columns: HeaderColumn[]): Column | undefined {
  let best: HeaderColumn | undefined;
  let bestScore = -Infinity;
  for (const h of columns) {
    const overlap = Math.min(cell.end, h.end) - Math.max(cell.x, h.x);
    const distance = Math.abs((cell.x + cell.end) / 2 - (h.x + h.end) / 2);
    const score = overlap > 0 ? 1000 + overlap : -distance;
    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }
  return best?.col;
}

const TABLE_END = /^(total|sub\s*total|grand\s*total|taxable|cgst|sgst|igst|round|less|add|amount\s*chargeable|in\s*words|rupees|terms|bank|declaration)\b/i;
const TOTAL_LINE = /(grand\s*total|total\s*amount|invoice\s*(total|value|amount)|net\s*(amount|payable|total)|amount\s*payable|bill\s*amount|^total\b|\btotal\b)/i;
const LETTERS = /[a-z]{2,}/i;

const PACK_SIZE = /(?:^|\s|[-–—])(\d+(?:\.\d+)?)\s*(kgs?|kilos?|gms?|g|ml|ltrs?|l|lit(?:re|er)s?)\.?$/i;

/** Join only adjacent number + measurement fragments, leaving the other columns intact. */
function joinMeasurements(cells: PdfCell[], rightEdge = Infinity): PdfCell[] {
  const result: PdfCell[] = [];
  for (const cell of cells) {
    const prev = result[result.length - 1];
    if (prev && cell.end <= rightEdge && /^\d+(?:\.\d+)?$/.test(prev.text) && /^[a-z]+\.?$/i.test(cell.text) &&
        PACK_SIZE.test(prev.text + ' ' + cell.text)) {
      result[result.length - 1] = { x: prev.x, end: cell.end, text: prev.text + ' ' + cell.text };
    } else result.push(cell);
  }
  return result;
}

/** Normalise OCR dash fragments and spacing only before a trailing pack size. */
function cleanName(text: string): string {
  const name = tidyItemName(text.replace(/\s+\d{6,8}$/, ''));
  const size = name.match(PACK_SIZE);
  if (!size || !size.index) return name;
  const prefix = name.slice(0, size.index).replace(/[\s–—-]+$/, '');
  const unit = unitFromWord(size[2]);
  return prefix + ' – ' + size[1] + ' ' + (unit === 'l' ? 'L' : unit ?? size[2].toLowerCase());
}

/** Works out one item from its quantity, rate, amount and GST % (whichever the bill has). */
function itemFigures(qty: number, rate: number, amount: number, gstPercent?: number): { rate: number; amount: number } | undefined {
  if (!(qty > 0)) return undefined;
  if (rate > 0 && amount > 0) {
    const plain = qty * rate;
    const tolerance = Math.max(1, amount * 0.01);
    if (Math.abs(plain - amount) <= tolerance) return { rate: amount / qty, amount };
    // The amount column includes GST (Vyapar / myBillBook style)
    const gstRates = gstPercent !== undefined ? [gstPercent] : [5, 12, 18, 28];
    if (gstRates.some((g) => Math.abs(plain * (1 + g / 100) - amount) <= tolerance)) return { rate, amount: plain };
    // Otherwise the printed amount is what is paid (a discount, or a rate per kg / per m)
    return { rate: amount / qty, amount };
  }
  if (rate > 0) return { rate, amount: qty * rate };
  if (amount > 0) return { rate: amount / qty, amount };
  return undefined;
}

/** Items under the table heading, column by column. */
function itemsFromTable(lines: PdfLine[], header: { index: number; columns: HeaderColumn[] }): ParsedBillItem[] {
  const items: ParsedBillItem[] = [];
  const firstNumberColumnX = Math.min(
    ...header.columns.filter((c) => c.col !== 'name' && c.col !== 'sno').map((c) => c.x),
    Infinity
  );
  let lastItemLine = -10;
  for (let i = header.index + 1; i < lines.length; i++) {
    const line = lines[i];
    // A heading again on the next page: carry on below it
    if (findHeader([line])) continue;
    const byColumn = new Map<Column, string[]>();
    const nameParts: string[] = [];
    let ownSerialCell = false;
    for (const cell of joinMeasurements(line.cells, firstNumberColumnX + 2)) {
      let col = columnOf(cell, header.columns);
      // A smudged row number can look like letters (e.g. "5" read as "LS").
      if (col !== 'sno' && cell.end <= firstNumberColumnX + 2 && (LETTERS.test(cell.text) || PACK_SIZE.test(cell.text))) col = 'name';
      if (col === 'sno') ownSerialCell = true;
      if (col === 'name') nameParts.push(cell.text);
      else if (col) byColumn.set(col, [...(byColumn.get(col) ?? []), cell.text]);
    }
    // A serial number stuck to the name is taken off ("1. Hose"); a name starting with a number
    // stays when the serial number has its own cell ("68 Oil")
    const joinedName = nameParts.join(' ');
    const hsn = byColumn.get('hsn')?.join('').match(/^(?:\d{4}|\d{6}|\d{8})$/)?.[0];
    const nameText = ownSerialCell ? joinedName : joinedName.replace(/^\d{1,3}[.)]?\s+/, '');
    if (TABLE_END.test(nameText) || (!nameText && TABLE_END.test(line.cells[0]?.text ?? ''))) {
      if (items.length) break;
      continue;
    }

    const numbersIn = (col: Column) => (byColumn.get(col) ?? []).flatMap(cellNumbers);
    const qtyNumbers = numbersIn('qty').filter((n) => !n.percent);
    const qty = qtyNumbers[0]?.value ?? 0;
    const unitWord = [...(byColumn.get('unit') ?? []), ...(byColumn.get('qty') ?? [])].map(unitFromWord).find(Boolean);
    const unit = qtyNumbers[0]?.unit ?? unitWord;
    const rate = numbersIn('rate').find((n) => !n.percent)?.value ?? 0;
    const amountNumbers = numbersIn('amount').filter((n) => !n.percent);
    const amount = amountNumbers[amountNumbers.length - 1]?.value ?? 0;
    const gstPercent = [...numbersIn('gst'), ...numbersIn('amount'), ...numbersIn('rate')].find((n) => n.percent)?.value;
    // "Total Kg" (or length): the rate may be per kg while the qty is in pieces / buckets
    const totalNumber = numbersIn('qtyTotal').find((n) => !n.percent);
    const totalQty = totalNumber?.value ?? 0;
    const totalUnit = totalNumber?.unit ?? header.columns.find((c) => c.col === 'qtyTotal')?.unit;
    const byTotal = totalQty > 0 && rate > 0 && amount > 0 && Math.abs(totalQty * rate - amount) <= Math.max(1, amount * 0.01);
    const figures = !LETTERS.test(nameText)
      ? undefined
      : byTotal && qty > 0
        ? { rate: amount / qty, amount }
        : byTotal
          ? { rate, amount }
          : itemFigures(qty, rate, amount, gstPercent);
    const alt = byTotal && qty > 0 ? { qty: round3(totalQty), unit: totalUnit, rate: round2(rate) } : undefined;
    if (!figures) {
      // A long name or the unit carried on to the next line under the item
      const last = items[items.length - 1];
      const hasNumbers = [...byColumn.keys()].some((col) => col !== 'unit' && numbersIn(col).length > 0);
      if (last && i - lastItemLine <= 2 && !hasNumbers) {
        if (LETTERS.test(nameText) && nameText.length <= 60) last.name = cleanName(`${last.name} ${nameText}`);
        if (!last.unit && unitWord) last.unit = unitWord;
      }
      continue;
    }
    lastItemLine = i;
    items.push({
      name: cleanName(nameText),
      ...(hsn ? { hsn } : {}),
      qty: round3(qty > 0 ? qty : totalQty),
      unit: qty > 0 ? unit : totalUnit,
      rate: round2(figures.rate),
      amount: round2(figures.amount),
      gstRate: gstPercent,
      ...(alt ? { alt } : {}),
    });
  }
  return items;
}

/** Items without a table heading: lines with a name, then qty, rate and amount that multiply out. */
function itemsByArithmetic(lines: PdfLine[]): ParsedBillItem[] {
  const items: ParsedBillItem[] = [];
  // Name as printed, and whether its leading number may be a serial number
  const rawNames: { text: string; ownSerial: boolean }[] = [];
  // A cell that is only a quantity or a rate ("180 kg", "150 / kg", "3,500 / unit") is not a name;
  // "68 Oil" is
  const figureOnly =
    /^[\s₹]*[\d.,]+\s*(\/\s*)?(kgs?|kilos?|gms?|g|ml|ltrs?|l|lit(re|er)s?|nos?|pcs?|pieces?|mtrs?|m|metres?|meters?|ft|feet|units?|each|ea|sets?|box(es)?|bags?|tins?|packs?|packets?|pkts?|pks?|rolls?|cans?|pairs?|doz)?\.?\s*$/i;
  for (const line of lines) {
    // A unit on its own ("MTR", "kg" in the "per" column) is not part of the name either
    const cells = joinMeasurements(line.cells);
    const nameCells = cells.filter((c) => LETTERS.test(c.text) && !figureOnly.test(c.text) && !unitFromWord(c.text));
    if (!nameCells.length || TOTAL_LINE.test(line.text) || TABLE_END.test(nameCells[0].text)) continue;
    const ownSerial = line.cells.some((c) => c.x < nameCells[0].x && /^\d{1,3}[.)]?$/.test(c.text.trim()));
    const afterName = cells.filter((c) => c.x > nameCells[0].x && !nameCells.includes(c));
    const numbers = afterName.flatMap((c, i) => {
      const found = cellNumbers(c.text);
      // "120.00 | MTR": the unit in the next cell belongs to the number before it
      const unitNext = unitFromWord(afterName[i + 1]?.text);
      const last = found[found.length - 1];
      if (unitNext && last && !last.unit && !last.percent) last.unit = unitNext;
      return found.map((n) => ({ ...n, cell: c }));
    });
    const plain = numbers.filter((n) => !n.percent);
    let found: ParsedBillItem | undefined;
    // The amount is one of the last numbers; qty and rate come before it
    for (let a = plain.length - 1; a >= 2 && !found; a--) {
      // Prefer the quantity closest to the rate when the pack size happens
      // to be the same number as the quantity.
      for (let q = a - 2; q >= 0 && !found; q--) {
        for (let r = q + 1; r < a && !found; r++) {
          const qty = plain[q].value;
          const rate = plain[r].value;
          const amount = plain[a].value;
          if (qty > 0 && rate > 0 && amount > 0 && Math.abs(qty * rate - amount) <= Math.max(0.5, amount * 0.005)) {
            // The measured size before the billed quantity belongs to the
            // product. Never append the HSN, the quantity or its unit.
            const description = nameCells.map((c) => c.text).join(' ');
            const size = afterName.find((c) => c.x < plain[q].cell.x && PACK_SIZE.test(c.text));
            found = {
              name: size && !PACK_SIZE.test(description) ? description + ' ' + size.text : description,
              qty: round3(qty),
              unit: plain[q].unit ?? plain[r].unit,
              rate: round2(rate),
              amount: round2(amount),
              gstRate: numbers.find((n) => n.percent)?.value,
            };
          }
        }
      }
    }
    if (found && LETTERS.test(found.name)) {
      items.push(found);
      rawNames.push({ text: found.name, ownSerial });
    }
  }
  // A number in front of the name is a serial number when it says so ("1." / "1)"), or when the
  // rows count 1, 2, 3…; "68 Oil", "46 Oil" keep theirs
  const leading = rawNames.map((n) => n.text.match(/^(\d{1,3})([.)]?)\s+/));
  const counted =
    leading.every((m) => m) && leading.every((m, i) => i === 0 || Number(m![1]) === Number(leading[i - 1]![1]) + 1) && Number(leading[0]?.[1]) <= 2;
  items.forEach((item, i) => {
    const m = leading[i];
    const strip = !rawNames[i].ownSerial && m && (m[2] || counted);
    item.name = cleanName(strip ? item.name.slice(m[0].length) : item.name);
  });
  return items.filter((item) => LETTERS.test(item.name));
}

const LABEL_BILL_NO = /\b(invoice|inv|bill|voucher|tax\s*invoice)\s*\.?\s*(no|number|num|#)\b\.?\s*[:\-.]?\s*/i;
const LABEL_DATE = /\b(invoice\s*date|bill\s*date|inv\.?\s*date|dated|date)\b\.?\s*[:\-.]?\s*/i;
const BILL_NO_TOKEN = /^[#:\s]*([A-Z0-9][A-Z0-9/\-_.]*\d[A-Z0-9/\-_.]*|\d+)/i;

/** The value printed after a label: in the same cell, the next cell, or the cell below it. */
function valueAfterLabel(lines: PdfLine[], label: RegExp, accept: (text: string) => string | undefined): string | undefined {
  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i].cells;
    for (let c = 0; c < cells.length; c++) {
      const m = cells[c].text.match(label);
      // "e-Way Bill No." is not the bill number
      if (!m || /e\s*-?\s*way\s*$/i.test(cells[c].text.slice(0, m.index ?? 0))) continue;
      const rest = cells[c].text.slice((m.index ?? 0) + m[0].length);
      const candidates = [rest, cells[c + 1]?.text];
      // The cell below the label (Tally prints "Invoice No." with the number under it)
      for (const below of lines.slice(i + 1, i + 3)) {
        const under = below.cells
          .filter((b) => b.end > cells[c].x - 5 && b.x < cells[c].end + 40)
          .sort((p, q) => Math.abs(p.x - cells[c].x) - Math.abs(q.x - cells[c].x))[0];
        if (under) candidates.push(under.text);
      }
      for (const text of candidates) {
        const value = text ? accept(text) : undefined;
        if (value) return value;
      }
    }
  }
  return undefined;
}

function acceptBillNo(text: string): string | undefined {
  // A date is not a bill number
  if (/^\d{1,2}[-/.\s](\d{1,2}|[a-z]{3,9})[-/.\s,]+\d{2,4}$/i.test(text.trim())) return undefined;
  const m = text.trim().match(BILL_NO_TOKEN);
  if (!m) return undefined;
  const value = m[1].replace(/[.\-/]+$/, '');
  if (/^(date|dated)$/i.test(value) || value.length > 30) return undefined;
  return value;
}

const snapGstRate = (rate: number) => [0, 5, 12, 18, 28].reduce((best, r) => (Math.abs(r - rate) < Math.abs(best - rate) ? r : best), 18);

/** Reads a bill from the lines of a PDF. */
export function parseBillText(lines: PdfLine[]): ParsedBill {
  if (!lines.length) return { items: [], hasText: false };

  const header = findHeader(lines);
  let items = header ? itemsFromTable(lines, header) : [];
  if (!items.length) items = itemsByArithmetic(lines);

  const billNo = valueAfterLabel(lines, LABEL_BILL_NO, acceptBillNo);
  const dateText = valueAfterLabel(lines, LABEL_DATE, (t) => (findDate(t) ? t : undefined));
  const date = (dateText ? findDate(dateText) : undefined) ?? lines.slice(0, 25).map((l) => findDate(l.text)).find(Boolean);

  // Total: the biggest amount on the "total" lines (the grand total is bigger than the sub total)
  let total: number | undefined;
  lines.forEach((line, i) => {
    if (!TOTAL_LINE.test(line.text) || /\btax\s*amount\b|\btotal\s*tax\b/i.test(line.text)) return;
    // The amount can be printed just under the word Total (a narrow column)
    const next = lines[i + 1];
    const cells = next && !LETTERS.test(next.text.replace(/\b(rs|inr)\b/gi, '')) ? [...line.cells, ...next.cells] : line.cells;
    for (const n of cells.flatMap((c) => cellNumbers(c.text))) {
      if (!n.percent && !n.unit && n.value > 0 && n.value < 1e8 && (total === undefined || n.value > total)) total = n.value;
    }
  });

  const subtotal = items.length ? round2(items.reduce((sum, i) => sum + i.amount, 0)) : undefined;

  // GST %: from the items, else from "CGST 9%" + "SGST 9%" / "IGST 18%", else from the amounts
  const itemRates = items.map((i) => i.gstRate).filter((r): r is number => r !== undefined && r > 0);
  let gstRate: number | undefined = itemRates.length ? snapGstRate(itemRates.sort((a, b) => a - b)[Math.floor(itemRates.length / 2)]) : undefined;
  if (gstRate === undefined) {
    const text = lines.map((l) => l.text).join('\n');
    // "CGST 9%", "CGST OUTPUT @ 9%", "IGST @18 %"
    const igst = text.match(/igst[a-z\s@:]{0,20}?(\d{1,2}(?:\.\d+)?)\s*%/i);
    const cgst = text.match(/cgst[a-z\s@:]{0,20}?(\d{1,2}(?:\.\d+)?)\s*%/i);
    const gst = text.match(/\bgst[a-z\s@:]{0,12}?\(?\s*(\d{1,2}(?:\.\d+)?)\s*%/i);
    if (igst) gstRate = snapGstRate(Number(igst[1]));
    else if (cgst) gstRate = snapGstRate(Number(cgst[1]) * 2);
    else if (gst) gstRate = snapGstRate(Number(gst[1]));
  }
  let tax: number | undefined;
  if (subtotal !== undefined && total !== undefined && total >= subtotal) {
    tax = round2(total - subtotal);
    const percent = subtotal > 0 ? (tax / subtotal) * 100 : NaN;
    if (gstRate === undefined && percent >= 0 && percent <= 30) gstRate = snapGstRate(percent);
  }
  return { billNo, date, items, subtotal, gstRate, tax, total, hasText: true };
}

/** The items add up to the bill's total, with its GST (or a usual GST rate). */
export function billAddsUp(bill: ParsedBill): boolean {
  const total = bill.total;
  if (!bill.items.length || !total) return false;
  const near = (value: number) => Math.abs(value - total) <= Math.max(2, total * 0.01);
  const sum = bill.items.reduce((s, i) => s + i.amount, 0);
  const withLineGst = bill.items.reduce((s, i) => s + i.amount * (1 + (i.gstRate ?? bill.gstRate ?? 0) / 100), 0);
  return near(withLineGst) || [0, 5, 12, 18, 28].some((r) => near(sum * (1 + r / 100)));
}

/** Of two readings of the same photo, the one to show: the one that adds up, else more items. */
export function betterBillReading(a: ParsedBill, b: ParsedBill): ParsedBill {
  const score = (bill: ParsedBill) =>
    (billAddsUp(bill) ? 1000 : 0) + bill.items.length * 10 + (bill.billNo ? 1 : 0) + (bill.date ? 1 : 0) +
    (bill.total ? 2 : 0) + (bill.hasText ? 1 : 0);
  return score(b) > score(a) ? b : a;
}

// ---------------------------------------------------------------------------------------------
// Bill names → stock items
// ---------------------------------------------------------------------------------------------

/** Unit words in names, as one spelling ("10 Kgs" = "10kg") */
const NAME_UNITS: Record<string, string> = {
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg',
  l: 'l', lt: 'l', ltr: 'l', ltrs: 'l', lit: 'l', lits: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
  ml: 'ml', mm: 'mm', cm: 'cm', cc: 'cc', bar: 'bar',
  m: 'm', mtr: 'm', mtrs: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm',
  ft: 'ft', feet: 'ft',
};

/**
 * The words of a name: a number and its unit make one size ("10 kg" → "10kg"); a unit on its
 * own is left out, so "White 10 kg" and "Red 10 kg" share only their size, not a word.
 */
function nameTokens(name: string): string[] {
  const raw = foldText(name)
    .replace(/"/g, ' inch ')
    .split(/[^a-z0-9/.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !['of', 'the', 'and', 'with', 'for', 'inch'].includes(t));
  const tokens: string[] = [];
  raw.forEach((t, i) => {
    const unit = NAME_UNITS[t];
    if (unit) {
      if (i > 0 && /^\d+(\.\d+)?$/.test(raw[i - 1])) tokens[tokens.length - 1] = `${raw[i - 1]}${unit}`;
      return;
    }
    const joined = t.match(/^(\d+(?:\.\d+)?)([a-z]+)$/);
    tokens.push(joined && NAME_UNITS[joined[2]] ? `${joined[1]}${NAME_UNITS[joined[2]]}` : t);
  });
  return tokens;
}

/** A size: 1/2, 3/8, 50mm, 68, 12cc ("R2", "2SN", "4SP" are hose types, not sizes). */
const isSize = (token: string) => /^\d+\/\d+$/.test(token) || /^\d+(\.\d+)?(mm|cm|cc|ml|l|ltr|kg|m|ft|bar)?$/.test(token);

export interface BillItemMatch {
  item: StockItem;
  /** Same name, or the name this item had on an earlier bill */
  sure: boolean;
}

/**
 * The stock item a bill line is (best guess). Sizes must agree: "1/2" never matches "3/8".
 * A name remembered from an earlier bill (billNames) always matches.
 */
export function matchStockItem(billName: string, items: StockItem[], billUnit?: StockUnit): BillItemMatch | undefined {
  const key = itemNameKey(billName);
  if (!key) return undefined;
  // A 15 L tin is one tin. Matching a loose litre stock card would add only one litre.
  if (isPackageUnit(billUnit)) items = items.filter((item) => item.unit === billUnit);
  const sure = items.find(
    (i) => !i.isService && (itemNameKey(i.name) === key || (i.billNames || []).some((n) => itemNameKey(n) === key))
  );
  if (sure) return { item: sure, sure: true };

  const billTokens = nameTokens(billName);
  const billSizes = billTokens.filter(isSize);
  let best: StockItem | undefined;
  let bestScore = 0;
  for (const item of items) {
    if (item.isService) continue;
    const tokens = nameTokens([item.name, item.size, item.partNo].filter(Boolean).join(' '));
    const sizes = tokens.filter(isSize);
    // Sizes must agree: both without a size, or the sizes of one all in the other
    if (!sizes.length !== !billSizes.length) continue;
    const [fewer, more] = sizes.length <= billSizes.length ? [sizes, billSizes] : [billSizes, sizes];
    if (!fewer.every((s) => more.includes(s))) continue;
    const shared = [...new Set(tokens)].filter((t) => billTokens.includes(t));
    // At least one word in common besides the size ("hose"), and half the shorter name in common
    if (!shared.some((t) => !isSize(t))) continue;
    const score = shared.length / Math.min(new Set(tokens).size, new Set(billTokens).size);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best && bestScore >= 0.5 ? { item: best, sure: false } : undefined;
}

function isPackageUnit(unit?: StockUnit): boolean {
  return unit === 'bag' || unit === 'tin' || unit === 'pack';
}

/**
 * Group of a new item from a bill: guessed from its name; a name with a weight ("Red 18 kg")
 * billed by the kg, or from a grease / oil vendor, is a grease.
 */
export function billItemGroup(name: string, line: Pick<ParsedBillItem, 'unit' | 'alt'>, vendorName?: string): string {
  const group = guessGroup(name, 'item');
  // Don't turn packaged goods like sunflower oil into loose lubricant stock.
  if (isPackageUnit(line.unit)) return groupPackKind(group) ? OTHERS_GROUP : group;
  const pack = lubricantPack(name);
  if (group === 'Lubricants' && pack?.unit === 'kg') return GREASE_GROUP;
  if (group !== OTHERS_GROUP) return group;
  const fromVendor = vendorName ? guessGroup(vendorName, 'item') : OTHERS_GROUP;
  const byWeight = line.unit === 'kg' || line.alt?.unit === 'kg';
  if (pack?.unit === 'kg' && (byWeight || fromVendor === GREASE_GROUP || fromVendor === 'Lubricants')) return GREASE_GROUP;
  if (pack?.unit === 'l' && LUBRICANT_GROUPS.includes(fromVendor)) return 'Lubricants';
  return group;
}

export type NewBillItem = Pick<StockItem, 'name' | 'hsn' | 'group' | 'unit' | 'brand' | 'gstRate' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>;

/**
 * A new stock item for a bill line nobody has yet: the bill's name, a guessed (or chosen) group,
 * and the unit it is sold in (a hose bought in metres is counted and sold in feet; an oil by the
 * can in litres, a grease by the bucket in kg — the size from the name, or chosen: `packQty`).
 */
export function newItemFromBill(
  line: ParsedBillItem,
  gstRate?: number,
  options: { vendorName?: string; group?: string; packQty?: number } = {}
): NewBillItem {
  const name = tidyItemName(line.name);
  const identity = { name, ...(line.hsn ? { hsn: line.hsn } : {}) };
  const group = options.group ? normalizeGroup(options.group) : billItemGroup(name, line, options.vendorName);
  // A bill without GST (a quotation) says nothing about the item's GST
  const gst = line.gstRate ?? (gstRate ? gstRate : undefined) ?? DEFAULT_GST_RATE;
  const kind = groupPackKind(group);
  if (kind) {
    // An oil whose name gives its can ("… (26 LTR)"): counted in litres, bought and sold by the can
    const fromName = lubricantPack(name);
    if (options.packQty && options.packQty > 0) {
      return { ...identity, group, unit: kind.unit, buyUnit: kind.label, buyUnitQty: options.packQty, sellUnit: 'pack', gstRate: gst };
    }
    if (fromName) return { ...identity, group, ...fromName, sellUnit: 'pack', gstRate: gst };
    // Size not known yet: by the litre / kg when the bill gives it so, else the size is asked
    return { ...identity, group, unit: kind.unit, buyUnit: kind.label, sellUnit: 'pack', gstRate: gst };
  }
  const unit: StockUnit = group === HOSE_GROUP && (line.unit === 'm' || line.unit === 'ft' || !line.unit) ? 'ft' : (line.unit ?? 'pcs');
  return {
    ...identity,
    group,
    unit,
    ...(group === HOSE_GROUP ? { brand: HOSE_BRAND } : {}),
    gstRate: gst,
  };
}

/**
 * A new oil / grease whose can or bucket size is not known, on a line that does not give litres
 * / kg: it cannot be counted until the size is chosen.
 */
export function needsPackSize(item: NewBillItem, line: Pick<ParsedBillItem, 'unit' | 'alt'>): boolean {
  if (item.sellUnit !== 'pack' || packOf(item)) return false;
  return !(line.unit === item.unit || line.alt?.unit === item.unit);
}

/**
 * A bill line as the stock item counts it: by weight / length when the item is counted in that
 * unit (180 kg at ₹150), else as billed (10 at ₹2,700), with the unit choice for the line.
 */
export function billLineForItem(
  line: Pick<ParsedBillItem, 'qty' | 'unit' | 'rate' | 'alt'>,
  item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>
): { qty: number; rate: number; unitChoice: string } {
  if (line.alt && line.alt.unit && line.alt.unit === item.unit) return { qty: line.alt.qty, rate: line.alt.rate, unitChoice: '' };
  return { qty: line.qty, rate: line.rate, unitChoice: unitChoiceForBill(line.unit, item) };
}

/**
 * A bill line in the item's own unit: quantity to add to stock and buying price per unit
 * (10 Buckets at ₹1,500 → 100 kg at ₹150).
 */
export function billLineInItemUnit(
  line: Pick<ParsedBillItem, 'qty' | 'unit' | 'rate' | 'alt'>,
  item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>
): { qty: number; unitCost: number; typed: { qty: number; rate: number; unitChoice: string } } {
  const typed = billLineForItem(line, item);
  const factor = unitChoices(item).find((c) => c.id === typed.unitChoice)?.factor ?? 1;
  return { qty: round3(typed.qty * factor), unitCost: factor ? typed.rate / factor : typed.rate, typed };
}

/** The unit choice (see unitChoices) for a bill line's unit on a stock item: '' or 'm' / 'ft'. */
export function unitChoiceForBill(
  billUnit: StockUnit | undefined,
  item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>
): string {
  // A line without a unit for an item sold by the can / bucket counts cans / buckets
  if (!billUnit) return sellPack(item) ? 'buy' : '';
  if (billUnit === item.unit) return '';
  if (billUnit === 'm' && item.unit === 'ft') return 'm';
  if (billUnit === 'ft' && item.unit === 'm') return 'ft';
  // "2 NOS" of oil counted in litres: 2 cans (the item's pack)
  if (packOf(item) && (billUnit === 'pcs' || billUnit === 'set' || billUnit === 'box' || isPackageUnit(billUnit))) return 'buy';
  return '';
}
