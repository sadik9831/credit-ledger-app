/**
 * Reading a vendor's bill from a PDF made by billing software (Tally, Vyapar, Busy, myBillBook…):
 * the PDF's text with its positions → bill no, date, items, GST and total. Pure logic: the text
 * comes from PdfTextReader (pdf.js). Photos and scanned PDFs have no text and are not read.
 *
 * Items are found under the table heading (Description / Qty / Rate / Amount …): each number is
 * put in the column whose heading is right above it. Without a heading, a line counts as an item
 * when it has a quantity, a rate and an amount that multiply out.
 */
import {
  DEFAULT_GST_RATE,
  HOSE_BRAND,
  HOSE_GROUP,
  foldText,
  guessGroup,
  itemNameKey,
  round2,
  round3,
  tidyItemName,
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
  /** In `unit` (as on the bill) */
  qty: number;
  unit?: StockUnit;
  /** Per bill unit, before GST (after any discount) */
  rate: number;
  /** qty × rate, before GST */
  amount: number;
  gstRate?: number;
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

type Column = 'sno' | 'name' | 'hsn' | 'qty' | 'unit' | 'rate' | 'disc' | 'gst' | 'amount';

const HEADINGS: [Column, RegExp][] = [
  ['sno', /^(s\.?\s?no\.?|sl\.?\s?no\.?|sr\.?\s?no\.?|#|no\.?)$/i],
  ['hsn', /^(hsn|sac|hsn\s*\/\s*sac|hsn\s*code|hsn\s*\/\s*sac\s*code)\b/i],
  ['qty', /^(qty|qnty|quantity|qty\.)\b/i],
  ['unit', /^(per|unit|units|uom)\.?$/i],
  ['rate', /^(rate|price|unit\s*price|price\s*\/\s*unit|rate\s*\/\s*unit|mrp)\b/i],
  ['disc', /^(disc|discount)\b/i],
  ['gst', /^(gst|igst|tax|gst\s*%|gst\s*rate|tax\s*%|tax\s*rate)\b/i],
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
}

/** The items table heading: a line with a description column and a qty / rate / amount column. */
function findHeader(lines: PdfLine[]): { index: number; columns: HeaderColumn[] } | undefined {
  for (let i = 0; i < lines.length; i++) {
    const columns: HeaderColumn[] = [];
    for (const cell of lines[i].cells) {
      const col = headingColumn(cell.text);
      // The first "amount"-like column is kept when a bill has two ("Taxable" and "Total")
      if (col && !(col === 'amount' && columns.some((c) => c.col === 'amount'))) columns.push({ col, x: cell.x, end: cell.end });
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

/** Name text: the HSN code is taken off its end when it got joined to the name. */
function cleanName(text: string): string {
  return tidyItemName(text.replace(/\s+\d{6,8}$/, ''));
}

/** Works out one item from its quantity, rate, amount and GST % (whichever the bill has). */
function itemFigures(qty: number, rate: number, amount: number, gstPercent?: number): { rate: number; amount: number } | undefined {
  if (!(qty > 0)) return undefined;
  if (rate > 0 && amount > 0) {
    const plain = qty * rate;
    const tolerance = Math.max(1, amount * 0.01);
    if (Math.abs(plain - amount) <= tolerance) return { rate: amount / qty, amount };
    // The amount column includes GST (Vyapar / myBillBook style)
    if (gstPercent !== undefined && Math.abs(plain * (1 + gstPercent / 100) - amount) <= tolerance) return { rate, amount: plain };
    // A discount: the amount is what was paid
    if (amount < plain) return { rate: amount / qty, amount };
    return { rate, amount: plain };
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
    for (const cell of line.cells) {
      let col = columnOf(cell, header.columns);
      // Text left of the number columns is part of the description
      if (cell.end <= firstNumberColumnX + 2 && LETTERS.test(cell.text)) col = 'name';
      if (col === 'name') nameParts.push(cell.text);
      else if (col) byColumn.set(col, [...(byColumn.get(col) ?? []), cell.text]);
    }
    const nameText = nameParts.join(' ').replace(/^\d{1,3}[.)]?\s+/, '');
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
    const figures = LETTERS.test(nameText) ? itemFigures(qty, rate, amount, gstPercent) : undefined;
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
      qty: round3(qty),
      unit,
      rate: round2(figures.rate),
      amount: round2(figures.amount),
      gstRate: gstPercent,
    });
  }
  return items;
}

/** Items without a table heading: lines with a name, then qty, rate and amount that multiply out. */
function itemsByArithmetic(lines: PdfLine[]): ParsedBillItem[] {
  const items: ParsedBillItem[] = [];
  for (const line of lines) {
    const nameCells = line.cells.filter((c) => LETTERS.test(c.text) && cellNumbers(c.text).every((n) => !n.unit));
    if (!nameCells.length || TOTAL_LINE.test(line.text) || TABLE_END.test(nameCells[0].text)) continue;
    const afterName = line.cells.filter((c) => c.x > nameCells[0].x && !nameCells.includes(c));
    const numbers = afterName.flatMap((c) => cellNumbers(c.text));
    const plain = numbers.filter((n) => !n.percent);
    let found: ParsedBillItem | undefined;
    // The amount is one of the last numbers; qty and rate come before it
    for (let a = plain.length - 1; a >= 2 && !found; a--) {
      for (let q = 0; q < a && !found; q++) {
        for (let r = q + 1; r < a && !found; r++) {
          const qty = plain[q].value;
          const rate = plain[r].value;
          const amount = plain[a].value;
          if (qty > 0 && rate > 0 && amount > 0 && Math.abs(qty * rate - amount) <= Math.max(0.5, amount * 0.005)) {
            found = {
              name: cleanName(nameCells.map((c) => c.text).join(' ').replace(/^\d{1,3}[.)]?\s+/, '')),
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
    if (found && LETTERS.test(found.name)) items.push(found);
  }
  return items;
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
    const gst = text.match(/\bgst[a-z\s@:]{0,12}?(\d{1,2}(?:\.\d+)?)\s*%/i);
    if (igst) gstRate = snapGstRate(Number(igst[1]));
    else if (cgst) gstRate = snapGstRate(Number(cgst[1]) * 2);
    else if (gst) gstRate = snapGstRate(Number(gst[1]));
  }
  let tax: number | undefined;
  if (subtotal !== undefined && total !== undefined && total >= subtotal) {
    tax = round2(total - subtotal);
    if (gstRate === undefined && subtotal > 0) gstRate = snapGstRate((tax / subtotal) * 100);
  }
  return { billNo, date, items, subtotal, gstRate, tax, total, hasText: true };
}

// ---------------------------------------------------------------------------------------------
// Bill names → stock items
// ---------------------------------------------------------------------------------------------

function nameTokens(name: string): string[] {
  return foldText(name)
    .replace(/"/g, ' inch ')
    .split(/[^a-z0-9/.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !['of', 'the', 'and', 'with', 'for', 'inch'].includes(t));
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
export function matchStockItem(billName: string, items: StockItem[]): BillItemMatch | undefined {
  const key = itemNameKey(billName);
  if (!key) return undefined;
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

/**
 * A new stock item for a bill line nobody has yet: the bill's name, a guessed group, and the unit
 * it is sold in (a hose bought in metres is counted and sold in feet).
 */
export function newItemFromBill(line: ParsedBillItem, gstRate?: number) {
  const name = tidyItemName(line.name);
  const group = guessGroup(name, 'item');
  const unit: StockUnit = group === HOSE_GROUP && (line.unit === 'm' || line.unit === 'ft' || !line.unit) ? 'ft' : (line.unit ?? 'pcs');
  return {
    name,
    group,
    unit,
    ...(group === HOSE_GROUP ? { brand: HOSE_BRAND } : {}),
    gstRate: line.gstRate ?? gstRate ?? DEFAULT_GST_RATE,
  };
}

/** The unit choice (see unitChoices) for a bill line's unit on a stock item: '' or 'm' / 'ft'. */
export function unitChoiceForBill(billUnit: StockUnit | undefined, item: Pick<StockItem, 'unit'>): string {
  if (!billUnit || billUnit === item.unit) return '';
  if (billUnit === 'm' && item.unit === 'ft') return 'm';
  if (billUnit === 'ft' && item.unit === 'm') return 'ft';
  return '';
}
