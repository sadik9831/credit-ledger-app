/**
 * Stock (inventory) — pure logic, no Firebase: units, statuses, search, the stock sync plan and
 * the starting list made from the item names on old invoices.
 *
 * How stock works (same idea as Tally / Vyapar):
 *  - every item has a card in `stock_items`;
 *  - every change is one line in `stock_moves` (+ in, − out): opening stock, stock in, stock out,
 *    adjustments (later: purchases, sales, counter sales, hose assemblies);
 *  - stock of an item = the sum of its lines. Nobody types the stock figure itself.
 * Each item also stores `stock` and `avgCost` so lists and the dashboard can show them without
 * reading every line; the background stock sync (useStockSync) keeps them equal to the lines.
 */
import { getTransactionTimestamp } from './dateFilters';

export const STOCK_ITEMS = 'stock_items';
export const STOCK_MOVES = 'stock_moves';

export type StockUnit = 'pcs' | 'ft' | 'm' | 'l' | 'kg' | 'set' | 'box';

export const STOCK_UNITS: { id: StockUnit; label: string; short: string }[] = [
  { id: 'pcs', label: 'Pcs', short: 'pcs' },
  { id: 'ft', label: 'Feet', short: 'ft' },
  { id: 'm', label: 'Metre', short: 'm' },
  { id: 'l', label: 'Litre', short: 'L' },
  { id: 'kg', label: 'Kg', short: 'kg' },
  { id: 'set', label: 'Set', short: 'set' },
  { id: 'box', label: 'Box', short: 'box' },
];

export const unitShort = (unit?: string) => STOCK_UNITS.find((u) => u.id === unit)?.short ?? (unit || 'pcs');

export const SERVICE_GROUP = 'Services';
export const STOCK_GROUPS = [
  'Hoses',
  'Fittings',
  'Ferrules',
  'Seals & O-rings',
  'Oil & grease',
  'Pumps & valves',
  'Machine parts',
  SERVICE_GROUP,
  'Others',
];

export const DEFAULT_GST_RATE = 18;

export interface StockItem {
  id: string;
  userId?: string;
  name: string;
  group?: string;
  brand?: string;
  partNo?: string;
  size?: string;
  /** Unit it is counted and sold in */
  unit: StockUnit;
  /** Unit it is bought in, e.g. "Roll" with buyUnitQty 50 (1 roll = 50 ft) */
  buyUnit?: string;
  buyUnitQty?: number;
  hsn?: string;
  gstRate?: number;
  /** Buying price per unit (last known) */
  buyPrice?: number;
  /** Selling price per unit */
  sellPrice?: number;
  /** true = sellPrice already includes GST (MRP) */
  priceIncludesGst?: boolean;
  rack?: string;
  /** Low-stock alert below this */
  minStock?: number;
  /** Labour / welding / crimping charges: a price, but no stock */
  isService?: boolean;
  /** Stored summary, kept equal to the stock lines by the stock sync */
  stock?: number;
  avgCost?: number | null;
  source?: string;
  createdAt?: any;
  updatedAt?: any;
}

/**
 * opening / in / out / adjust: typed on the item.
 * purchase / sale / counter: made by a bill (vendor bill, invoice, counter sale) — they change or
 * disappear together with that bill.
 */
export type StockMoveType = 'opening' | 'in' | 'out' | 'adjust' | 'purchase' | 'sale' | 'counter';

export interface StockMove {
  id: string;
  userId?: string;
  itemId: string;
  type: StockMoveType | string;
  /** + comes in, − goes out (in the item's unit) */
  qty: number;
  /** Buying price per unit, for stock that comes in (opening stock, stock in, purchase) */
  unitCost?: number;
  /** Selling price per unit, for a sale */
  unitPrice?: number;
  reason?: string;
  note?: string;
  /** The bill this line belongs to (vendor_transactions / transactions / invoices / counter_sales) */
  refCollection?: string;
  refId?: string;
  /** "Invoice INV/2026-27/012 · Ramesh", "Bill 1187 · Lakshmi Hose Traders", "Counter sale" */
  refLabel?: string;
  date?: any;
  createdAt?: any;
  /** Saved on this phone, not uploaded yet */
  pending?: boolean;
}

export const MOVE_LABELS: Record<string, string> = {
  opening: 'Opening stock',
  in: 'Stock in',
  out: 'Stock out',
  adjust: 'Adjustment',
  purchase: 'Purchase',
  sale: 'Sale',
  counter: 'Counter sale',
};

/** A line made by a bill: change the bill, not the line. */
export const isBillLine = (m: Pick<StockMove, 'refId'>) => !!m.refId;

/** One stock item line on a bill, as the bill wants it (the bill's own stock lines are made from these). */
export interface StockLineInput {
  itemId: string;
  /** + in (purchase), − out (sale), in the item's unit */
  qty: number;
  unitCost?: number;
  unitPrice?: number;
}

/**
 * Change in each item's stock when a bill's old lines are replaced by new ones
 * (editing a bill; for a new bill there are no old lines, for a deleted bill no new ones).
 */
export function stockChangeByItem(oldMoves: Pick<StockMove, 'itemId' | 'qty'>[], newLines: Pick<StockLineInput, 'itemId' | 'qty'>[]) {
  const change = new Map<string, number>();
  oldMoves.forEach((m) => change.set(m.itemId, round3((change.get(m.itemId) ?? 0) - (Number(m.qty) || 0))));
  newLines.forEach((l) => change.set(l.itemId, round3((change.get(l.itemId) ?? 0) + (Number(l.qty) || 0))));
  return change;
}

/**
 * Selling price for an invoice line from the item card: before GST, or with GST when the invoice
 * is typed with prices that include GST.
 */
export function sellPriceFor(item: Pick<StockItem, 'sellPrice' | 'priceIncludesGst' | 'gstRate'>, invoiceIncludesGst: boolean): number {
  const price = Number(item.sellPrice) || 0;
  if (!price) return 0;
  const rate = Number.isFinite(Number(item.gstRate)) ? Number(item.gstRate) : DEFAULT_GST_RATE;
  if (!!item.priceIncludesGst === invoiceIncludesGst) return round2(price);
  return invoiceIncludesGst ? round2(price * (1 + rate / 100)) : round2(price / (1 + rate / 100));
}

/** A line on a purchase bill or counter sale, as typed (qty and rate as text; rate per the chosen unit). */
export interface EditableStockLine {
  key: string;
  itemId: string;
  qty: string;
  rate: string;
  /** Typed in the buying unit (e.g. rolls) instead of the item's own unit (feet) */
  inBuyUnit?: boolean;
}

/** How many of the item's own unit one typed unit is (1 roll = 50 ft → 50). */
export const lineUnitFactor = (line: Pick<EditableStockLine, 'inBuyUnit'>, item?: Pick<StockItem, 'buyUnitQty'>) =>
  line.inBuyUnit && Number(item?.buyUnitQty) > 0 ? Number(item?.buyUnitQty) : 1;

/** Quantity, price per item unit and line total of a typed line. */
export function lineFigures(line: EditableStockLine, item?: Pick<StockItem, 'buyUnitQty'>) {
  const factor = lineUnitFactor(line, item);
  const typedQty = parseNumber(line.qty);
  const typedRate = parseNumber(line.rate);
  const qtyTyped = Number.isFinite(typedQty) && typedQty > 0 ? typedQty : 0;
  const rateTyped = Number.isFinite(typedRate) && typedRate > 0 ? typedRate : 0;
  return {
    /** In the item's own unit */
    qty: round3(qtyTyped * factor),
    /** Per item unit */
    rate: factor ? rateTyped / factor : rateTyped,
    total: round2(qtyTyped * rateTyped),
  };
}

/** Stock items matching what is typed in an item box, best first (name starts with it, then A–Z). */
export function suggestStockItems(items: StockItem[], typed: string, limit = 5): StockItem[] {
  const q = foldText(typed);
  if (!q) return [];
  return items
    .filter((i) => matchesStockSearch(i, typed))
    .sort((a, b) => {
      const aStarts = foldText(a.name).startsWith(q) ? 0 : 1;
      const bStarts = foldText(b.name).startsWith(q) ? 0 : 1;
      return aStarts - bStarts || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
    })
    .slice(0, limit);
}

export const MOVE_REASONS: Record<'in' | 'out' | 'adjust', string[]> = {
  in: ['Bought', 'Customer returned', 'Found', 'Other'],
  out: ['Sold', 'Used in shop', 'Damaged', 'Lost', 'Other'],
  adjust: ['Count mistake', 'Damaged', 'Lost', 'Found', 'Used in shop'],
};

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Typed number ("4.5", "1,200") → number; empty or invalid → NaN */
export function parseNumber(text: string | number | undefined | null): number {
  if (typeof text === 'number') return text;
  const cleaned = String(text ?? '').replace(/,/g, '').trim();
  if (!cleaned) return NaN;
  return Number(cleaned);
}

/** "37 ft", "4.5 m", "−1 pcs" ("+50 ft" with sign: true) */
export function formatQty(n: number | undefined, unit?: string, options: { sign?: boolean } = {}): string {
  const value = round3(Number(n) || 0);
  const figure = Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const sign = value < 0 ? '−' : options.sign && value > 0 ? '+' : '';
  return `${sign}${figure} ${unitShort(unit)}`;
}

/** "₹4,359", "₹117.82", "₹6,480.10" */
export function formatRupees(n: number | undefined): string {
  const value = round2(Number(n) || 0);
  const digits = Number.isInteger(value) ? 0 : 2;
  return `₹${value.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export type StockStatus = 'service' | 'check' | 'out' | 'low' | 'ok';

/**
 * CHECK = below zero (sold before its stock was entered; a count fixes it), OUT = zero,
 * LOW = below the minimum set on the item.
 */
export function stockStatus(item: Pick<StockItem, 'isService' | 'stock' | 'minStock'>): StockStatus {
  if (item.isService) return 'service';
  const stock = round3(Number(item.stock) || 0);
  if (stock < 0) return 'check';
  if (stock === 0) return 'out';
  const min = Number(item.minStock) || 0;
  if (min > 0 && stock < min) return 'low';
  return 'ok';
}

/** Items to order or check: below their minimum (including zero), or below zero. */
export function needsAttention(item: Pick<StockItem, 'isService' | 'stock' | 'minStock'>): boolean {
  const status = stockStatus(item);
  if (status === 'check' || status === 'low') return true;
  return status === 'out' && (Number(item.minStock) || 0) > 0;
}

/** Buying cost per unit used for stock value and profit: the average, else the last buying price. */
export function itemCost(item: Pick<StockItem, 'avgCost' | 'buyPrice'>): number {
  const avg = Number(item.avgCost);
  if (avg > 0) return avg;
  return Number(item.buyPrice) || 0;
}

export interface StockSummary {
  /** Items whose stock is counted (services excluded) */
  itemCount: number;
  serviceCount: number;
  /** Value of all stock at buying cost */
  value: number;
  /** Items below their minimum or below zero */
  attentionCount: number;
}

export function summarizeStock(items: StockItem[]): StockSummary {
  let itemCount = 0;
  let serviceCount = 0;
  let value = 0;
  let attentionCount = 0;
  for (const item of items) {
    if (item.isService) {
      serviceCount++;
      continue;
    }
    itemCount++;
    value += Math.max(Number(item.stock) || 0, 0) * itemCost(item);
    if (needsAttention(item)) attentionCount++;
  }
  return { itemCount, serviceCount, value: round2(value), attentionCount };
}

/** Lower case, '' and curly quotes as ", single spaces. */
export function foldText(text?: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/['’`]{2}|[”“″]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every typed word must appear in the name, part no., size, brand, group or rack. */
export function matchesStockSearch(item: StockItem, searchText: string): boolean {
  const q = foldText(searchText);
  if (!q) return true;
  const haystack = foldText(
    [item.name, item.partNo, item.size, item.brand, item.group, item.rack].filter(Boolean).join(' | ')
  );
  return q.split(' ').every((word) => haystack.includes(word));
}

export function sortItemsByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', 'en', { numeric: true, sensitivity: 'base' })
  );
}

/** Same item even if typed differently: case, spaces, '' vs ", "1\"- Spiral" vs "1\" Spiral". */
export function itemNameKey(name: string): string {
  return foldText(name)
    .replace(/[-–—:,;()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/g, '')
    .trim();
}

/** Tidies a typed name: single spaces, no tabs, '' → ". */
export function tidyItemName(name: string): string {
  return (name || '')
    .replace(/''/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * "Add many items": one item per line, optionally with today's count after the last comma
 * ("Hose 1/2" R2, 50"). Names already in the list, or typed twice, are left out.
 */
export function parseItemLines(
  text: string,
  existingNames: string[]
): { items: { name: string; qty?: number }[]; duplicates: string[] } {
  const seen = new Set(existingNames.map(itemNameKey));
  const items: { name: string; qty?: number }[] = [];
  const duplicates: string[] = [];
  for (const line of (text || '').split(/\r?\n/)) {
    let namePart = line;
    let qty: number | undefined;
    const comma = line.lastIndexOf(',');
    if (comma > 0) {
      const after = line.slice(comma + 1).trim();
      const n = parseNumber(after);
      if (after && Number.isFinite(n) && n >= 0) {
        namePart = line.slice(0, comma);
        qty = n;
      }
    }
    const name = tidyItemName(namePart);
    if (!name) continue;
    const key = itemNameKey(name);
    if (seen.has(key)) {
      duplicates.push(name);
      continue;
    }
    seen.add(key);
    items.push(qty === undefined ? { name } : { name, qty });
  }
  return { items, duplicates };
}

// ---------------------------------------------------------------------------------------------
// Stock sync: stored stock / average cost = what the stock lines add up to
// ---------------------------------------------------------------------------------------------

const moveTime = (m: StockMove) => getTransactionTimestamp(m);

function createdMs(m: StockMove): number {
  return getTransactionTimestamp(m.createdAt);
}

/** Oldest first (date, then when it was entered). */
export function sortMovesOldestFirst(moves: StockMove[]): StockMove[] {
  return [...moves].sort(
    (a, b) => moveTime(a) - moveTime(b) || createdMs(a) - createdMs(b) || (a.id || '').localeCompare(b.id || '')
  );
}

/**
 * Stock and average buying cost from an item's lines. Average cost is the moving average of
 * what came in (Tally's default): 5 ft at 116 + 50 ft at 118 → 117.82. Stock that came in
 * without a price (a count, "found") is valued at the current average, or at the item's buying
 * price when there is no average yet.
 */
export function summarizeMoves(moves: StockMove[], fallbackCost = 0): { stock: number; avgCost: number | null } {
  let stock = 0;
  let avg: number | null = null;
  for (const m of sortMovesOldestFirst(moves)) {
    const qty = Number(m.qty) || 0;
    const cost = Number(m.unitCost);
    if (qty > 0) {
      const have = Math.max(stock, 0);
      if (cost > 0) {
        avg = avg === null || have === 0 ? cost : (have * avg + qty * cost) / (have + qty);
      } else if (avg === null && fallbackCost > 0) {
        avg = fallbackCost;
      }
    }
    stock += qty;
  }
  return { stock: round3(stock), avgCost: avg === null ? null : round2(avg) };
}

/** Average cost after stock comes in, worked out on the phone at once (the sync confirms it). */
export function nextAverageCost(
  item: Pick<StockItem, 'stock' | 'avgCost' | 'buyPrice'>,
  qty: number,
  unitCost: number
): number | null {
  if (!(qty > 0) || !(unitCost > 0)) return item.avgCost ?? null;
  const have = Math.max(Number(item.stock) || 0, 0);
  const avg = Number(item.avgCost) > 0 ? Number(item.avgCost) : Number(item.buyPrice) || 0;
  if (!(avg > 0) || have === 0) return round2(unitCost);
  return round2((have * avg + qty * unitCost) / (have + qty));
}

/** Running stock after each line, newest first (for the item's history). */
export function movesWithBalance(moves: StockMove[]): (StockMove & { balance: number })[] {
  let running = 0;
  const withBalance = sortMovesOldestFirst(moves).map((m) => {
    running = round3(running + (Number(m.qty) || 0));
    return { ...m, balance: running };
  });
  return withBalance.reverse();
}

export interface StockSyncUpdate {
  id: string;
  data: { stock?: number; avgCost?: number | null };
}

/** Items whose stored stock / average cost differ from their lines. */
export function planStockSync(items: StockItem[], moves: StockMove[]): StockSyncUpdate[] {
  const byItem = new Map<string, StockMove[]>();
  for (const m of moves) {
    if (!m.itemId) continue;
    const list = byItem.get(m.itemId);
    if (list) list.push(m);
    else byItem.set(m.itemId, [m]);
  }
  const updates: StockSyncUpdate[] = [];
  for (const item of items) {
    if (item.isService) continue;
    const { stock, avgCost } = summarizeMoves(byItem.get(item.id) ?? [], Number(item.buyPrice) || 0);
    const data: StockSyncUpdate['data'] = {};
    if (Math.abs((Number(item.stock) || 0) - stock) > 0.0005 || typeof item.stock !== 'number') data.stock = stock;
    const storedAvg = typeof item.avgCost === 'number' ? item.avgCost : null;
    if (avgCost === null ? storedAvg !== null : storedAvg === null || Math.abs(storedAvg - avgCost) > 0.005) {
      data.avgCost = avgCost;
    }
    if (Object.keys(data).length) updates.push({ id: item.id, data });
  }
  return updates;
}

// ---------------------------------------------------------------------------------------------
// Starting list from the item names on old invoices
// ---------------------------------------------------------------------------------------------

export type SuggestionKind = 'item' | 'service' | 'skip';

/** One item line from a sales invoice or a purchase bill. */
export interface NameSource {
  name: string;
  /** Price per piece before GST */
  rate?: number;
  gstRate?: number;
  date?: number;
  from: 'sale' | 'purchase';
}

export interface ItemSuggestion {
  key: string;
  name: string;
  /** How many invoice / bill lines had this name */
  count: number;
  lastSellRate?: number;
  lastBuyRate?: number;
  gstRate?: number;
  lastDate: number;
  kind: SuggestionKind;
  group: string;
  /** Why it is a service / skipped, shown under the name */
  reason?: string;
}

const SERVICE_WORDS =
  /\b(weld\w*|labou?r|charges?|works?|bending|sitting|cracks?|pressing|repair\w*|finishing|servic\w*|cutting|turning|machining|boring|threading|crimping)\b/i;
const TEST_NAME = /^\s*test\b/i;
const HOSE_WORDS = /\b(pipes?|hoses?)\b/i;
/** Ends in a length in feet ("- 9 F", "10 ft", "4 Feets"): a hose cut to length for a machine */
const MADE_TO_LENGTH = /\d\s*(f|ft|feet|feets)\s*$/i;

export function guessKind(name: string): { kind: SuggestionKind; reason?: string } {
  if (TEST_NAME.test(name)) return { kind: 'skip', reason: 'Looks like a test entry' };
  if (SERVICE_WORDS.test(name)) return { kind: 'service', reason: 'Work / labour: price only, no stock' };
  if (HOSE_WORDS.test(name) || MADE_TO_LENGTH.test(name)) {
    return { kind: 'skip', reason: 'Hose made to order: add hoses by size instead (assemblies come in stage 3)' };
  }
  return { kind: 'item' };
}

export function guessGroup(name: string, kind: SuggestionKind): string {
  if (kind === 'service') return SERVICE_GROUP;
  const n = name.toLowerCase();
  if (/\b(oil|grease)\b/.test(n)) return 'Oil & grease';
  if (/\b(seals?|o ?rings?|orings?|gaskets?)\b/.test(n)) return 'Seals & O-rings';
  if (/\bferrules?\b/.test(n)) return 'Ferrules';
  if (/\b(fittings?|nipples?|elbows?|unions?|connectors?|couplings?|jic|bsp)\b/.test(n)) return 'Fittings';
  if (HOSE_WORDS.test(n) || MADE_TO_LENGTH.test(n)) return 'Hoses';
  if (/\b(pumps?|valves?|cylinders?|motors?)\b/.test(n)) return 'Pumps & valves';
  if (
    /\b(teeth|tooth|bolts?|nuts?|keys?|switch\w*|shafts?|locks?|koller|collars?|rollers?|washers?|handles?|plates?|bearings?|pins?|bush\w*|edaptor|adapt[eo]r|cutter)\b/.test(
      n
    )
  ) {
    return 'Machine parts';
  }
  return 'Others';
}

/**
 * Groups invoice / bill lines by item name (typing differences ignored) into suggestions:
 * the most used spelling, how often it was billed, the last selling and buying price, and a
 * guess whether it is a stock item, a service, or better skipped.
 */
export function collectItemSuggestions(sources: NameSource[], existingNames: string[] = []): ItemSuggestion[] {
  const existing = new Set(existingNames.map(itemNameKey));
  const groups = new Map<
    string,
    { spellings: Map<string, { count: number; last: number }>; count: number; lastDate: number; sell?: { rate: number; date: number }; buy?: { rate: number; date: number }; gst?: { rate: number; date: number } }
  >();

  for (const src of sources) {
    const name = tidyItemName(src.name);
    if (name.length < 2) continue;
    const key = itemNameKey(name);
    if (!key || existing.has(key)) continue;
    const date = Number(src.date) || 0;
    let g = groups.get(key);
    if (!g) {
      g = { spellings: new Map(), count: 0, lastDate: 0 };
      groups.set(key, g);
    }
    g.count++;
    g.lastDate = Math.max(g.lastDate, date);
    const spelling = g.spellings.get(name) ?? { count: 0, last: 0 };
    spelling.count++;
    spelling.last = Math.max(spelling.last, date);
    g.spellings.set(name, spelling);
    const rate = Number(src.rate);
    if (rate > 0) {
      const slot = src.from === 'purchase' ? 'buy' : 'sell';
      if (!g[slot] || date >= g[slot]!.date) g[slot] = { rate: round2(rate), date };
    }
    const gst = Number(src.gstRate);
    if (src.from === 'sale' && gst >= 0 && Number.isFinite(gst) && src.gstRate !== undefined) {
      if (!g.gst || date >= g.gst.date) g.gst = { rate: gst, date };
    }
  }

  const kindOrder: Record<SuggestionKind, number> = { item: 0, service: 1, skip: 2 };
  const suggestions: ItemSuggestion[] = [];
  for (const [key, g] of groups) {
    // Most used spelling; on a tie the latest one
    const [name] = [...g.spellings.entries()].sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)[0];
    const { kind, reason } = guessKind(name);
    suggestions.push({
      key,
      name,
      count: g.count,
      lastSellRate: g.sell?.rate,
      lastBuyRate: g.buy?.rate,
      gstRate: g.gst?.rate,
      lastDate: g.lastDate,
      kind,
      group: guessGroup(name, kind),
      reason,
    });
  }
  return suggestions.sort(
    (a, b) => kindOrder[a.kind] - kindOrder[b.kind] || b.count - a.count || a.name.localeCompare(b.name)
  );
}
