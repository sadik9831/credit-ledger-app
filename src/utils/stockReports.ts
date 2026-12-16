/**
 * Stock check and stock reports (stock Stage 3) — pure logic, no Firebase.
 *  - Stock check: what is counted together (a rack, a group, the items below zero).
 *  - Order list: items below their minimum, and how much to order.
 *  - Profit: sales before GST minus the average buying cost when each was sold.
 *  - Dead stock: items in stock that have not been sold for some days.
 *  - Value: stock at buying cost, by group.
 *  - Counter sales: by day, cash and UPI.
 */
import { getTransactionTimestamp } from './dateFilters';
import {
  FT_PER_M,
  allStockGroups,
  groupKey,
  gstRateOf,
  itemCost,
  needsAttention,
  packOf,
  packSizeText,
  round2,
  round3,
  sortItemsByName,
  sortMovesOldestFirst,
  stockStatus,
  unitShort,
  type StockItem,
  type StockMove,
} from './stock';

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Stock check
// ---------------------------------------------------------------------------------------------

/** "h1 " → "H1": a rack typed in small or capital letters is the same rack. */
export const rackKey = (rack?: string) => (rack || '').trim().toUpperCase();

/** Items counted together in one stock check. */
export interface CheckPlace {
  key: string;
  label: string;
  items: StockItem[];
}

/**
 * What can be counted together: each rack, the items with no rack, each group, the items below
 * zero (CHECK) and everything. Services have no stock and are left out.
 */
export function stockCheckPlaces(items: StockItem[]): {
  racks: CheckPlace[];
  noRack: StockItem[];
  groups: CheckPlace[];
  belowZero: StockItem[];
  all: StockItem[];
} {
  const all = sortItemsByName(items.filter((i) => !i.isService));
  const racks = new Map<string, StockItem[]>();
  const groups = new Map<string, StockItem[]>();
  const noRack: StockItem[] = [];
  for (const item of all) {
    const rack = rackKey(item.rack);
    if (rack) {
      const list = racks.get(rack);
      if (list) list.push(item);
      else racks.set(rack, [item]);
    } else {
      noRack.push(item);
    }
    const group = groupKey(item.group);
    const inGroup = groups.get(group);
    if (inGroup) inGroup.push(item);
    else groups.set(group, [item]);
  }
  const order = allStockGroups(all);
  return {
    racks: [...racks.keys()]
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }))
      .map((rack) => ({ key: `rack:${rack}`, label: `Rack ${rack}`, items: racks.get(rack) ?? [] })),
    noRack,
    groups: order
      .filter((g) => groups.has(g.toLowerCase()))
      .map((g) => ({ key: `group:${g}`, label: g, items: groups.get(g.toLowerCase()) ?? [] })),
    belowZero: all.filter((i) => stockStatus(i) === 'check'),
    all,
  };
}

/** How many of these items were counted in a stock check, and the oldest of those counts. */
export function checkedSummary(items: Pick<StockItem, 'checkedAt'>[]): { checked: number; oldestMs: number } {
  let checked = 0;
  let oldestMs = 0;
  for (const item of items) {
    const ms = getTransactionTimestamp(item.checkedAt);
    if (!ms) continue;
    checked += 1;
    if (!oldestMs || ms < oldestMs) oldestMs = ms;
  }
  return { checked, oldestMs };
}

// ---------------------------------------------------------------------------------------------
// Order list (low stock)
// ---------------------------------------------------------------------------------------------

/**
 * The unit an item is ordered in, and how many of the item's own unit one of it is: its pack
 * (Roll of 50 m, Can of 26 L, Bucket of 18 kg), metres for a hose counted in feet, else its own unit.
 */
export function orderUnit(item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>): { label: string; factor: number; packSize?: string } {
  const pack = packOf(item);
  if (pack) return { label: pack.label, factor: pack.qty, packSize: packSizeText(pack.qty, item.unit) };
  if (item.unit === 'ft') return { label: 'm', factor: FT_PER_M };
  return { label: unitShort(item.unit), factor: 1 };
}

/** Items to order: below the minimum set on them (zero included). Items below zero are counted first, not ordered. */
export function itemsToOrder(items: StockItem[]): StockItem[] {
  return sortItemsByName(items.filter((i) => !i.isService && needsAttention(i) && stockStatus(i) !== 'check'));
}

/** How many to order (in the order unit): enough to have twice the minimum; whole packs, at least 1. */
export function suggestedOrderCount(item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'stock' | 'minStock'>): number {
  const min = Math.max(Number(item.minStock) || 0, 0);
  const have = Math.max(Number(item.stock) || 0, 0);
  const need = Math.max(min * 2 - have, 0);
  const { factor } = orderUnit(item);
  return Math.max(1, Math.ceil(round3(need / factor) - 1e-9));
}

/** "2 Can of 26 L", "1 Roll of 50 m", "11 m", "82 pcs" */
export function orderQtyText(count: number, item: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>): string {
  const unit = orderUnit(item);
  const figure = round3(count).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return `${figure} ${unit.label}${unit.packSize ? ` of ${unit.packSize}` : ''}`;
}

/** The order list sent to a vendor on WhatsApp. */
export function orderMessage(lines: { item: StockItem; count: number }[]): string {
  return ['Please send:', ...lines.map(({ item, count }, i) => `${i + 1}. ${item.name} — ${orderQtyText(count, item)}`)].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Profit
// ---------------------------------------------------------------------------------------------

/** Lines that are sales with a price: invoices (app and website) and counter sales. */
export const isSaleMove = (m: Pick<StockMove, 'type' | 'qty'>) => (m.type === 'sale' || m.type === 'counter') && (Number(m.qty) || 0) < 0;

/**
 * How an invoice was priced, for its older sale lines (saved before the price before GST was kept
 * on the line): "prices include GST" at `rate` %, and the share left after its discount (`factor`:
 * 0.9 for a 10% discount).
 */
export interface InvoiceGst {
  includesGst: boolean;
  rate: number;
  factor: number;
}

/** Share of an invoice left after its discount: (amount − discount) ÷ amount; 1 without one. */
export function discountFactor(amount: number, discount: number): number {
  const a = Number(amount) || 0;
  const d = Math.max(0, Number(discount) || 0);
  return a > 0 && d > 0 ? Math.max(0, (a - Math.min(d, a)) / a) : 1;
}

/** An invoice document's pricing (app invoice in `transactions`, website invoice in `invoices`). */
export function invoicePricing(collectionName: string, data: Record<string, any> | undefined): InvoiceGst {
  const d = data ?? {};
  if (collectionName === 'invoices') {
    return { includesGst: false, rate: 0, factor: discountFactor(d.amountBeforeTax, d.discountAmount) };
  }
  const rate = Number(d.taxPercent) || 0;
  return { includesGst: !!d.pricesIncludeTax && rate > 0, rate, factor: discountFactor(d.subtotal, d.discount) };
}

/**
 * Selling price per unit before GST (and after the invoice's discount) of a sale line.
 *  - Lines saved now keep it (netPrice).
 *  - Counter sales: prices include the item's GST, no discount.
 *  - Website invoices: the rate is before GST; the invoice's discount comes off.
 *  - Older app invoices: as the invoice was made — "prices include GST", GST added on top, or no
 *    GST — less its discount.
 */
export function saleNetPrice(move: StockMove, item?: Pick<StockItem, 'gstRate'>, invoiceGst?: InvoiceGst): number {
  if (typeof move.netPrice === 'number') return move.netPrice;
  const price = Number(move.unitPrice) || 0;
  if (move.refCollection === 'counter_sales') return price / (1 + gstRateOf(item) / 100);
  const factor = invoiceGst?.factor ?? 1;
  if (move.refCollection === 'transactions' && invoiceGst?.includesGst) return (price / (1 + invoiceGst.rate / 100)) * factor;
  return price * factor;
}

/**
 * Invoices whose sale lines don't say their price before GST: each is read once, and the price is
 * then saved on its lines. Keys are "collection/id".
 */
export function invoicesNeedingGst(moves: StockMove[]): string[] {
  const keys = new Set<string>();
  moves.forEach((m) => {
    if (needsNetPrice(m)) keys.add(`${m.refCollection}/${m.refId}`);
  });
  return [...keys];
}

/** A sale line on an invoice (app or website) saved before its price before GST was kept */
export const needsNetPrice = (m: StockMove) =>
  isSaleMove(m) && !!m.refId && (m.refCollection === 'transactions' || m.refCollection === 'invoices') && typeof m.netPrice !== 'number';

/**
 * Buying cost per unit of each sale line when it was sold: the moving average of what had come in
 * by then (as for the stock value). Before anything came in at a price: `fallbackCost`.
 */
export function costAtSale(moves: StockMove[], fallbackCost: number): Map<string, number> {
  const costs = new Map<string, number>();
  let stock = 0;
  let avg: number | null = null;
  for (const m of sortMovesOldestFirst(moves)) {
    const qty = Number(m.qty) || 0;
    const cost = Number(m.unitCost);
    if (qty > 0) {
      const have = Math.max(stock, 0);
      if (cost > 0) avg = avg === null || have === 0 ? cost : (have * avg + qty * cost) / (have + qty);
      else if (avg === null && fallbackCost > 0) avg = fallbackCost;
    } else if (qty < 0 && isSaleMove(m)) {
      costs.set(m.id, avg ?? fallbackCost);
    }
    stock += qty;
  }
  return costs;
}

export interface ProfitRow {
  item: StockItem;
  /** Sold, in the item's own unit */
  qty: number;
  /** Before GST */
  sales: number;
  /** Buying cost of what was sold (lines with a known cost) */
  cost: number;
  /** Sales of the lines with a known cost, minus their cost */
  profit: number;
  /** Sales whose buying cost is not known (no buying price on the item) */
  salesNoCost: number;
}

export interface ProfitReport {
  rows: ProfitRow[];
  sales: number;
  cost: number;
  profit: number;
  salesNoCost: number;
  /** Items with sales but no buying price */
  itemsNoCost: number;
}

/** Profit of the sales dated from `fromMs` up to (not including) `toMs`, by item, best first. */
export function profitReport(
  items: StockItem[],
  moves: StockMove[],
  fromMs: number,
  toMs: number,
  invoiceGst: Map<string, InvoiceGst> = new Map()
): ProfitReport {
  const byItem = new Map<string, StockMove[]>();
  for (const m of moves) {
    if (!m.itemId) continue;
    const list = byItem.get(m.itemId);
    if (list) list.push(m);
    else byItem.set(m.itemId, [m]);
  }
  const rows: ProfitRow[] = [];
  for (const item of items) {
    const list = byItem.get(item.id);
    if (item.isService || !list) continue;
    const sold = list.filter((m) => {
      if (!isSaleMove(m)) return false;
      const ms = getTransactionTimestamp(m.date);
      return ms >= fromMs && ms < toMs;
    });
    if (!sold.length) continue;
    const costs = costAtSale(list, itemCost(item));
    const row: ProfitRow = { item, qty: 0, sales: 0, cost: 0, profit: 0, salesNoCost: 0 };
    for (const m of sold) {
      const qty = -(Number(m.qty) || 0);
      const sales = qty * saleNetPrice(m, item, m.refId ? invoiceGst.get(`${m.refCollection}/${m.refId}`) : undefined);
      const unitCost = costs.get(m.id) ?? 0;
      row.qty += qty;
      row.sales += sales;
      if (unitCost > 0) {
        row.cost += qty * unitCost;
        row.profit += sales - qty * unitCost;
      } else {
        row.salesNoCost += sales;
      }
    }
    rows.push({
      ...row,
      qty: round3(row.qty),
      sales: round2(row.sales),
      cost: round2(row.cost),
      profit: round2(row.profit),
      salesNoCost: round2(row.salesNoCost),
    });
  }
  rows.sort((a, b) => b.profit - a.profit || b.sales - a.sales || a.item.name.localeCompare(b.item.name));
  const sum = (pick: (r: ProfitRow) => number) => round2(rows.reduce((s, r) => s + pick(r), 0));
  return {
    rows,
    sales: sum((r) => r.sales),
    cost: sum((r) => r.cost),
    profit: sum((r) => r.profit),
    salesNoCost: sum((r) => r.salesNoCost),
    itemsNoCost: rows.filter((r) => r.salesNoCost > 0).length,
  };
}

/** First day of the month of `ms` (local time), and of the month after it. */
export function monthRange(ms: number): { from: number; to: number } {
  const d = new Date(ms);
  return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() };
}

/** "December 2026" */
export function monthLabel(ms: number): string {
  return new Date(ms).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

/** Month of the oldest sale line (to stop going back before it); 0 when nothing was sold. */
export function firstSaleMonth(moves: StockMove[]): number {
  let first = 0;
  moves.forEach((m) => {
    if (!isSaleMove(m)) return;
    const ms = getTransactionTimestamp(m.date);
    if (ms && (!first || ms < first)) first = ms;
  });
  return first ? monthRange(first).from : 0;
}

// ---------------------------------------------------------------------------------------------
// Dead stock
// ---------------------------------------------------------------------------------------------

/** Lines that mean the item went out to someone: sold on a bill, counter sale, stock out. */
const isUsedMove = (m: Pick<StockMove, 'type' | 'qty'>) =>
  (m.type === 'sale' || m.type === 'counter' || m.type === 'out') && (Number(m.qty) || 0) < 0;

export interface DeadStockRow {
  item: StockItem;
  value: number;
  /** Last time it was sold or taken out; 0 = never */
  lastOutMs: number;
}

/**
 * Items in stock that have not been sold (or taken out) for `days` days, most money stuck first.
 * Only items that were in stock before that: a new item can't be "not sold for 90 days" yet.
 */
export function deadStock(
  items: StockItem[],
  moves: StockMove[],
  days: number,
  nowMs: number
): { rows: DeadStockRow[]; value: number; cutoffMs: number; firstLineMs: number } {
  const cutoffMs = nowMs - days * DAY_MS;
  const first = new Map<string, number>();
  const lastOut = new Map<string, number>();
  let firstLineMs = 0;
  for (const m of moves) {
    const ms = getTransactionTimestamp(m.date);
    if (!ms || !m.itemId) continue;
    if (!firstLineMs || ms < firstLineMs) firstLineMs = ms;
    const f = first.get(m.itemId);
    if (f === undefined || ms < f) first.set(m.itemId, ms);
    if (isUsedMove(m) && ms > (lastOut.get(m.itemId) ?? 0)) lastOut.set(m.itemId, ms);
  }
  const rows: DeadStockRow[] = [];
  for (const item of items) {
    const stock = Number(item.stock) || 0;
    const since = first.get(item.id);
    if (item.isService || stock <= 0 || since === undefined || since >= cutoffMs) continue;
    const out = lastOut.get(item.id) ?? 0;
    if (out >= cutoffMs) continue;
    rows.push({ item, value: round2(stock * itemCost(item)), lastOutMs: out });
  }
  rows.sort((a, b) => b.value - a.value || a.item.name.localeCompare(b.item.name));
  return { rows, value: round2(rows.reduce((s, r) => s + r.value, 0)), cutoffMs, firstLineMs };
}

// ---------------------------------------------------------------------------------------------
// Stock value
// ---------------------------------------------------------------------------------------------

export interface ValueGroup {
  group: string;
  value: number;
  items: { item: StockItem; value: number }[];
}

/** Stock value at buying cost by group (groups in the usual order, items most value first). */
export function stockValueByGroup(items: StockItem[]): { groups: ValueGroup[]; value: number; noCost: StockItem[] } {
  const byGroup = new Map<string, { item: StockItem; value: number }[]>();
  const noCost: StockItem[] = [];
  for (const item of items) {
    if (item.isService) continue;
    const stock = Math.max(Number(item.stock) || 0, 0);
    const cost = itemCost(item);
    if (stock > 0 && !(cost > 0)) noCost.push(item);
    const group = groupKey(item.group);
    const list = byGroup.get(group) ?? [];
    list.push({ item, value: round2(stock * cost) });
    byGroup.set(group, list);
  }
  const order = allStockGroups(items.filter((i) => !i.isService));
  const groups = order.filter((g) => byGroup.has(g.toLowerCase())).map((group) => {
    const list = (byGroup.get(group.toLowerCase()) ?? []).sort((a, b) => b.value - a.value || a.item.name.localeCompare(b.item.name));
    return { group, value: round2(list.reduce((s, r) => s + r.value, 0)), items: list };
  });
  return { groups, value: round2(groups.reduce((s, g) => s + g.value, 0)), noCost: sortItemsByName(noCost) };
}

// ---------------------------------------------------------------------------------------------
// Counter sales
// ---------------------------------------------------------------------------------------------

export interface CounterSaleRecord {
  id: string;
  date?: any;
  items?: { name?: string }[];
  total?: number;
  paidBy?: 'cash' | 'upi';
}

export interface CounterDay {
  /** Start of the day (local time) */
  dayMs: number;
  sales: CounterSaleRecord[];
  total: number;
  upi: number;
  cash: number;
}

export type CounterPeriod = 'today' | 'week' | 'month' | 'lastMonth';

/** [from, to) of a period, local time. The week starts on Sunday, as elsewhere in the app. */
export function periodRange(period: CounterPeriod, nowMs: number): { from: number; to: number } {
  const now = new Date(nowMs);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  switch (period) {
    case 'today':
      return { from: today, to: tomorrow };
    case 'week':
      return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()).getTime(), to: tomorrow };
    case 'month':
      return { from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(), to: tomorrow };
    default:
      return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), to: new Date(now.getFullYear(), now.getMonth(), 1).getTime() };
  }
}

/** Counter sales of a period by day, newest first, with cash and UPI. */
export function counterSalesByDay(
  sales: CounterSaleRecord[],
  fromMs: number,
  toMs: number
): { days: CounterDay[]; count: number; total: number; cash: number; upi: number } {
  const days = new Map<number, CounterDay>();
  let count = 0;
  for (const sale of sales) {
    const ms = getTransactionTimestamp(sale.date);
    if (!ms || ms < fromMs || ms >= toMs) continue;
    const d = new Date(ms);
    const dayMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const day = days.get(dayMs) ?? { dayMs, sales: [], total: 0, upi: 0, cash: 0 };
    const total = Number(sale.total) || 0;
    day.sales.push(sale);
    day.total = round2(day.total + total);
    if (sale.paidBy === 'upi') day.upi = round2(day.upi + total);
    else day.cash = round2(day.cash + total);
    days.set(dayMs, day);
    count += 1;
  }
  const list = [...days.values()].sort((a, b) => b.dayMs - a.dayMs);
  list.forEach((day) => day.sales.sort((a, b) => getTransactionTimestamp(b.date) - getTransactionTimestamp(a.date)));
  const sum = (pick: (d: CounterDay) => number) => round2(list.reduce((s, d) => s + pick(d), 0));
  return { days: list, count, total: sum((d) => d.total), cash: sum((d) => d.cash), upi: sum((d) => d.upi) };
}
