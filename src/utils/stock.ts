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

export type StockUnit = 'pcs' | 'ft' | 'm' | 'l' | 'kg' | 'set' | 'box' | 'bag' | 'tin' | 'pack';

export const STOCK_UNITS: { id: StockUnit; label: string; short: string }[] = [
  { id: 'pcs', label: 'Pcs', short: 'pcs' },
  { id: 'ft', label: 'Feet', short: 'ft' },
  { id: 'm', label: 'Metre', short: 'm' },
  { id: 'l', label: 'Litre', short: 'L' },
  { id: 'kg', label: 'Kg', short: 'kg' },
  { id: 'set', label: 'Set', short: 'set' },
  { id: 'box', label: 'Box', short: 'box' },
  { id: 'bag', label: 'Bag', short: 'bag' },
  { id: 'tin', label: 'Tin', short: 'tin' },
  { id: 'pack', label: 'Pack', short: 'pack' },
];

export const unitShort = (unit?: string) => STOCK_UNITS.find((u) => u.id === unit)?.short ?? (unit || 'pcs');

export const HOSE_GROUP = 'Hose';
export const OTHERS_GROUP = 'Others';
/** The only groups (services are kept in Others: they are marked "Service" on the item itself) */
export const JCB_LUBRICANTS_GROUP = 'Jcb Lubricants';
export const JCB_SPARES_GROUP = 'Jcb Spares';
/** Greases: counted in kg, bought and sold by the bucket (5, 10, 18 kg) */
export const GREASE_GROUP = 'Grease';
export const STOCK_GROUPS = ['Lubricants', JCB_LUBRICANTS_GROUP, GREASE_GROUP, 'Spares', JCB_SPARES_GROUP, HOSE_GROUP, 'Fittings', OTHERS_GROUP];
/** Oils and greases: counted in litres / kg, bought and sold by the can (20 L, 26 L) or bucket */
export const LUBRICANT_GROUPS = ['Lubricants', JCB_LUBRICANTS_GROUP, GREASE_GROUP];
export const isLubricantGroup = (group?: string) => LUBRICANT_GROUPS.includes(normalizeGroup(group));
/** Can sizes offered with one tap (litres) */
export const CAN_SIZES = [20, 26];
/** Grease bucket sizes offered with one tap (kg) */
export const BUCKET_SIZES = [5, 10, 18];

/** A pack an item is sold by, with its sizes offered with one tap: Can (oil, L), Bucket (grease, kg). */
export interface SalePackKind {
  id: 'can' | 'bucket';
  label: string;
  unit: StockUnit;
  sizes: number[];
}
export const SALE_PACKS: SalePackKind[] = [
  { id: 'can', label: 'Can', unit: 'l', sizes: CAN_SIZES },
  { id: 'bucket', label: 'Bucket', unit: 'kg', sizes: BUCKET_SIZES },
];
/** "Can" / "Bucket" → its kind; other packs (Roll, Box, Barrel) → undefined */
export const salePackKind = (label?: string) => SALE_PACKS.find((p) => p.label.toLowerCase() === (label || '').trim().toLowerCase());
/** The pack a group's items are sold by at first: grease by the bucket, oils by the can */
export function groupPackKind(group?: string): SalePackKind | undefined {
  const g = normalizeGroup(group);
  if (g === GREASE_GROUP) return SALE_PACKS[1];
  return LUBRICANT_GROUPS.includes(g) ? SALE_PACKS[0] : undefined;
}

/**
 * A lubricant's pack from its name: "… 26 lit" → 1 Can = 26 L, "… 210 Lit" → 1 Barrel = 210 L,
 * "… 18 kg" → 1 Bucket = 18 kg ("1 kg" → Tin). Null when the name has no size.
 */
export function lubricantPack(name: string): { unit: StockUnit; buyUnit: string; buyUnitQty: number } | null {
  const n = (name || '').toLowerCase();
  const litres = n.match(/(\d{1,3}(?:\.\d+)?)\s*(l|lt|ltr|ltrs|lit|lits|litre|litres|liter|liters)\b/);
  if (litres && Number(litres[1]) > 0) {
    const qty = Number(litres[1]);
    return { unit: 'l', buyUnit: qty > 60 ? 'Barrel' : 'Can', buyUnitQty: qty };
  }
  const kg = n.match(/(\d{1,3}(?:\.\d+)?)\s*(kg|kgs|kilo|kilos)\b/);
  if (kg && Number(kg[1]) > 0) return { unit: 'kg', buyUnit: Number(kg[1]) >= 5 ? 'Bucket' : 'Tin', buyUnitQty: Number(kg[1]) };
  return null;
}

/**
 * Card fields a new lubricant starts with: counted in litres (grease: kg), bought and sold by the
 * can (grease: bucket); the size from the name when it says so, else it is chosen.
 */
export function lubricantDefaults(name: string, group?: string): Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'> {
  const pack = lubricantPack(name);
  if (pack) return { ...pack, sellUnit: 'pack' };
  const kind = groupPackKind(group) ?? SALE_PACKS[0];
  return { unit: kind.unit, buyUnit: kind.label, sellUnit: 'pack' };
}
/** Brand filled in for a hose when none is typed */
export const HOSE_BRAND = 'Global';

/** Groups used before (Dec 2026) → the group they belong to now. */
const OLD_GROUPS: Record<string, string> = {
  hoses: HOSE_GROUP,
  hose: HOSE_GROUP,
  ferrules: 'Fittings',
  'seals & o-rings': 'Spares',
  'pumps & valves': 'Spares',
  'machine parts': 'Spares',
  'oil & grease': 'Lubricants',
  services: OTHERS_GROUP,
};

/** Longest name for a group the user makes */
export const MAX_GROUP_NAME = 30;

/** A group name as typed, tidied: spaces trimmed and squeezed. */
export const tidyGroupName = (name?: string) => (name || '').trim().replace(/\s+/g, ' ');

/**
 * The item's group: one of STOCK_GROUPS (old names are moved to their new group), or a group the
 * user made (any other name, kept as typed). No group = Others.
 */
export function normalizeGroup(group?: string): string {
  const tidy = tidyGroupName(group);
  const name = tidy.toLowerCase();
  if (!name) return OTHERS_GROUP;
  return STOCK_GROUPS.find((g) => g.toLowerCase() === name) ?? OLD_GROUPS[name] ?? tidy;
}

/** Groups compared without case: "pumps" is the "Pumps" group. */
export const groupKey = (group?: string) => normalizeGroup(group).toLowerCase();
export const sameGroup = (a?: string, b?: string) => groupKey(a) === groupKey(b);

/** A group the user made (not one of STOCK_GROUPS) */
export const isOwnGroup = (group?: string) => !STOCK_GROUPS.includes(normalizeGroup(group));

/**
 * Every group, in order: the shop's groups, then the user's own groups A–Z (the saved ones and the
 * ones on items), Others last.
 */
export function allStockGroups(items: Pick<StockItem, 'group'>[], saved: string[] = []): string[] {
  const own = new Map<string, string>();
  for (const g of [...saved, ...items.map((i) => i.group)]) {
    if (!tidyGroupName(g) || !isOwnGroup(g)) continue;
    const name = normalizeGroup(g);
    if (!own.has(name.toLowerCase())) own.set(name.toLowerCase(), name);
  }
  const ownSorted = [...own.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  return [...STOCK_GROUPS.filter((g) => g !== OTHERS_GROUP), ...ownSorted, OTHERS_GROUP];
}

/** The groups with one more in them (a new group just typed), before Others. */
export function withGroup(groups: string[], extra?: string): string[] {
  if (!tidyGroupName(extra) || groups.some((g) => sameGroup(g, extra))) return groups;
  const others = groups.indexOf(OTHERS_GROUP);
  const name = normalizeGroup(extra);
  return others < 0 ? [...groups, name] : [...groups.slice(0, others), name, ...groups.slice(others)];
}

/** A typed group name as the group it already is (any case, old names too), else tidied. */
export function matchGroupName(name: string, groups: string[]): string {
  return groups.find((g) => sameGroup(g, name)) ?? normalizeGroup(name);
}

/** 1 metre = 3.2808 feet */
export const FT_PER_M = 1 / 0.3048;

export const DEFAULT_GST_RATE = 18;

/** GST % of an item (18 when not set). */
export function gstRateOf(item?: Pick<StockItem, 'gstRate'>): number {
  const rate = Number(item?.gstRate);
  return item?.gstRate !== undefined && item?.gstRate !== null && Number.isFinite(rate) ? rate : DEFAULT_GST_RATE;
}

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
  /** Pack it is bought (and maybe sold) in, e.g. "Roll" with buyUnitQty 50 (1 roll = 50 ft), "Can" with 26 (L) */
  buyUnit?: string;
  buyUnitQty?: number;
  /**
   * 'pack' = sold by the pack (1 Can): bills show "1 Can", sellPrice is per pack, stock goes down by
   * the pack's quantity (26 L). '' / missing = sold in the item's own unit.
   */
  sellUnit?: 'pack' | '';
  hsn?: string;
  gstRate?: number;
  /** Buying price per unit (last known) */
  buyPrice?: number;
  /** Selling price per unit */
  sellPrice?: number;
  /**
   * true = MRP item (e.g. oil cans): sellPrice always includes GST, for every customer.
   * false = the same price, with GST inside or added on top depending on the customer.
   */
  priceIncludesGst?: boolean;
  /** Names this item had on vendor bills read from PDFs ("HYD HOSE 1/2 2SN"), to match it next time */
  billNames?: string[];
  rack?: string;
  /** Low-stock alert below this */
  minStock?: number;
  /** Labour / welding / crimping charges: a price, but no stock */
  isService?: boolean;
  /** When it was last counted in a stock check */
  checkedAt?: any;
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
  /** The selling price per unit before GST (sales saved from Dec 2026 on; see saleNetPrice) */
  netPrice?: number;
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
  /** unitPrice before GST, for a sale */
  netPrice?: number;
  /** Shown on the line in the item's history ("Hose assembly") */
  note?: string;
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
 * Selling price for a bill line from the item card, as typed on a bill whose prices include GST
 * (`invoiceIncludesGst`) or have GST added on top.
 *  - Normal item: the same price both ways. The customer decides: ₹120 with GST inside, or
 *    ₹120 + GST.
 *  - MRP item (priceIncludesGst): GST is always inside, so on a "+ GST" bill the price before GST
 *    is filled (MRP ÷ 1.18) and the customer still pays the MRP.
 */
export function sellPriceFor(item: Pick<StockItem, 'sellPrice' | 'priceIncludesGst' | 'gstRate'>, invoiceIncludesGst: boolean): number {
  const price = Number(item.sellPrice) || 0;
  if (!price) return 0;
  if (!item.priceIncludesGst || invoiceIncludesGst) return round2(price);
  return round2(price / (1 + gstRateOf(item) / 100));
}

/** A line on a purchase bill or counter sale, as typed (qty and rate as text; rate per the chosen unit). */
export interface EditableStockLine {
  /** Preserve the original vendor description even when linked to a local stock alias. */
  billName?: string;
  hsn?: string;
  key: string;
  itemId: string;
  qty: string;
  rate: string;
  /** Unit the qty and rate are typed in: '' = the item's own unit; see unitChoices */
  unitChoice?: string;
}

/** A unit a quantity can be typed in, and how many of the item's own unit one of it is. */
export interface UnitChoice {
  /** '' = the item's own unit · 'm' / 'ft' = metres / feet · 'buy' = the item's buying unit (roll) */
  id: string;
  label: string;
  factor: number;
}

const METRE_NAMES = /^(m|mtrs?|meters?|metres?)$/i;

/** Units an item can be bought in: its own unit, metres for an item sold in feet (and the other
 * way round), and its buying unit (Roll of 50 ft) when one is set. */
export function unitChoices(item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>): UnitChoice[] {
  const choices: UnitChoice[] = [{ id: '', label: unitShort(item?.unit), factor: 1 }];
  if (!item) return choices;
  if (item.unit === 'ft') choices.push({ id: 'm', label: 'm', factor: FT_PER_M });
  if (item.unit === 'm') choices.push({ id: 'ft', label: 'ft', factor: 1 / FT_PER_M });
  const buyUnit = (item.buyUnit || '').trim();
  const per = Number(item.buyUnitQty);
  const sameAsMetre = METRE_NAMES.test(buyUnit) && item.unit === 'ft';
  if (buyUnit && per > 0 && !sameAsMetre) choices.push({ id: 'buy', label: buyUnit, factor: per });
  return choices;
}

/** Unit a purchase is typed in at first: hoses are sold in feet but bought in metres. */
export const defaultBuyChoice = (item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>) =>
  item?.unit === 'ft' ? 'm' : sellPack(item) ? 'buy' : '';

/** The item's pack (1 Can = 26 L), when it has one. */
export function packOf(item?: Pick<StockItem, 'buyUnit' | 'buyUnitQty'>): { label: string; qty: number } | null {
  const label = (item?.buyUnit || '').trim();
  const qty = Number(item?.buyUnitQty);
  return label && qty > 0 ? { label, qty } : null;
}

/** The pack an item is sold by ("1 Can"), or null when it is sold in its own unit. */
export function sellPack(item?: Pick<StockItem, 'buyUnit' | 'buyUnitQty' | 'sellUnit'>) {
  return item?.sellUnit === 'pack' ? packOf(item) : null;
}

/** "Can" for an item sold by the can, else its own unit ("ft"). */
export const sellUnitLabel = (item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>) =>
  sellPack(item)?.label ?? unitShort(item?.unit);

type PackFields = Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty' | 'sellUnit'>;

/**
 * Oils and greases sold by the can / bucket are counted in cans / buckets on screen ("10 Can").
 * Their stock lines stay in litres / kg, so a loose sale (5 L) still comes off. Null for other items.
 */
export function countPackOf(item?: PackFields): { label: string; qty: number } | null {
  return item?.unit === 'l' || item?.unit === 'kg' ? sellPack(item) : null;
}

/** The unit stock is counted in on screen: "Can", "Bucket", else the item's own unit ("ft"). */
export const countUnitLabel = (item?: PackFields) => countPackOf(item)?.label ?? unitShort(item?.unit);

/**
 * Stock as it is counted (`n` is in the item's own unit): "10 Can", "9 Can + 21 L" (an open can),
 * "21 L" (less than a can), "−1 Can"; items not counted in packs as before ("37 ft").
 */
export function formatStock(n: number | undefined, item?: PackFields, options: { sign?: boolean } = {}): string {
  const pack = countPackOf(item);
  if (!pack) return formatQty(n, item?.unit, options);
  const value = round3(Number(n) || 0);
  const size = abs3(value);
  const whole = Math.floor(round3(size / pack.qty) + 1e-9);
  const rest = Math.max(0, round3(size - whole * pack.qty));
  const parts: string[] = [];
  if (whole > 0 || rest === 0) parts.push(`${whole.toLocaleString('en-IN')} ${pack.label}`);
  if (rest > 0) parts.push(formatQty(rest, item?.unit));
  const text = parts.join(' + ');
  if (value < 0) return parts.length > 1 ? `−(${text})` : `−${text}`;
  return `${options.sign && value > 0 ? '+' : ''}${text}`;
}
const abs3 = (n: number) => round3(Math.abs(n));

/** True when `n` (in the item's own unit) is a whole number of the packs it is counted in. */
export function isWholePacks(n: number, item?: PackFields): boolean {
  const pack = countPackOf(item);
  if (!pack) return false;
  const packs = Math.abs(Number(n) || 0) / pack.qty;
  return Math.abs(packs - Math.round(packs)) < 0.0005;
}

/**
 * A price per the item's own unit, per the pack it is counted in (₹161.5385 per L → ₹4,200 per
 * Can). Prices saved on lines keep 2 decimals per litre, so a whole-rupee pack price is restored.
 */
export function pricePerPack(perUnit: number, packQty: number): number {
  const value = (Number(perUnit) || 0) * packQty;
  const rupees = Math.round(value);
  return Math.abs(value - rupees) <= 0.005 * packQty + 1e-9 ? rupees : round2(value);
}

/** Units a sale (counter sale) can be typed in: the item's own unit, and its pack when it has one. */
export function saleUnitChoices(item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>): UnitChoice[] {
  const choices: UnitChoice[] = [{ id: '', label: unitShort(item?.unit), factor: 1 }];
  const pack = packOf(item);
  if (pack) choices.push({ id: 'buy', label: pack.label, factor: pack.qty });
  return choices;
}

/** "m", "ft", "Roll (50 ft)" */
export function unitChoiceLabel(choice: UnitChoice, item?: Pick<StockItem, 'unit'>): string {
  return choice.id === 'buy' ? `${choice.label} (${packSizeText(choice.factor, item?.unit)})` : choice.label;
}

/** Hose rolls are bought by length in metres */
export const ROLL_METRES = [20, 50, 100];

/** Size of a pack: "50 m" for a roll of a feet item (bought in metres), else "26 L", "50 ft". */
export function packSizeText(qty: number, unit?: string): string {
  if (unit === 'ft') {
    // Only a roll typed in metres (20 m, 50 m, 12.5 m) shows in metres
    const metres = Math.round(((Number(qty) || 0) / FT_PER_M) * 10) / 10;
    if (Math.abs(metres * FT_PER_M - (Number(qty) || 0)) < 0.01) return `${metres} m`;
  }
  return formatQty(qty, unit);
}

/** How many of the item's own unit one typed unit is (1 roll = 50 ft → 50, 1 m = 3.28 ft). */
export function lineUnitFactor(line: Pick<EditableStockLine, 'unitChoice'>, item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>) {
  return unitChoices(item).find((c) => c.id === (line.unitChoice || ''))?.factor ?? 1;
}

/** Price without GST, from a price that includes GST at `gstRate` %. */
export const withoutGst = (price: number, gstRate: number) => price / (1 + (Number(gstRate) || 0) / 100);

/** Quantity, price per item unit and line total of a typed line. */
export function lineFigures(line: EditableStockLine, item?: Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>) {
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

/** One purchase bill line worked out: qty in the item's unit, buying price and total before GST. */
export interface PurchaseLineFigures {
  line: EditableStockLine;
  qty: number;
  /** Per item unit, before GST */
  rate: number;
  /** Before GST */
  total: number;
}

/**
 * A purchase bill's items, amounts and GST. The rates are typed before GST, or with GST included
 * (`ratesIncludeGst`: when only the price with GST is known); stock always gets the price
 * before GST.
 */
export function purchaseBillFigures(
  lines: EditableStockLine[],
  itemsById: Map<string, Pick<StockItem, 'unit' | 'buyUnit' | 'buyUnitQty'>>,
  gstRate: number,
  ratesIncludeGst: boolean
): { lines: PurchaseLineFigures[]; subtotal: number; tax: number; total: number } {
  const rate = Math.max(0, Number(gstRate) || 0);
  let typedSum = 0;
  const figures = lines.map((line) => {
    const f = lineFigures(line, itemsById.get(line.itemId));
    typedSum += f.total;
    return ratesIncludeGst
      ? { line, qty: f.qty, rate: withoutGst(f.rate, rate), total: round2(withoutGst(f.total, rate)) }
      : { line, qty: f.qty, rate: f.rate, total: f.total };
  });
  typedSum = round2(typedSum);
  if (ratesIncludeGst) {
    const subtotal = round2(withoutGst(typedSum, rate));
    return { lines: figures, subtotal, tax: round2(typedSum - subtotal), total: typedSum };
  }
  const tax = round2((typedSum * rate) / 100);
  return { lines: figures, subtotal: typedSum, tax, total: round2(typedSum + tax) };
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

/** One line of "Add many items": name, then today's count, buying price (cp), selling price (sp). */
export interface ItemLine {
  name: string;
  qty?: number;
  buyPrice?: number;
  sellPrice?: number;
}

/** "120", "₹120", "" (left empty) — a figure after the name. */
function itemLineFigure(text: string): number | null | undefined {
  const t = text.replace(/₹|rs\.?/gi, '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * "Add many items": one item per line — name, count, cp, sp — the figures optional and any of
 * them left empty ("Hose 1/2" R2,100,45,60", "Hose 3/8" R2,50", "Ferrule,,9,25"). A name with a
 * comma in it stays whole ("Seal kit, JCB 3DX"). Names already in the list, or typed twice, are
 * left out.
 */
export function parseItemLines(text: string, existingNames: string[]): { items: ItemLine[]; duplicates: string[] } {
  const seen = new Set(existingNames.map(itemNameKey));
  const items: ItemLine[] = [];
  const duplicates: string[] = [];
  for (const line of (text || '').split(/\r?\n/)) {
    const parts = line.split(',');
    // Up to 3 figures at the end of the line (count, cp, sp)
    let cut = parts.length;
    while (cut > 1 && parts.length - cut < 3 && itemLineFigure(parts[cut - 1]) !== undefined) cut--;
    const name = tidyItemName(parts.slice(0, cut).join(','));
    if (!name) continue;
    const [qty, buyPrice, sellPrice] = parts.slice(cut).map(itemLineFigure);
    const key = itemNameKey(name);
    if (seen.has(key)) {
      duplicates.push(name);
      continue;
    }
    seen.add(key);
    items.push({
      name,
      ...(typeof qty === 'number' ? { qty } : {}),
      ...(typeof buyPrice === 'number' && buyPrice > 0 ? { buyPrice } : {}),
      ...(typeof sellPrice === 'number' && sellPrice > 0 ? { sellPrice } : {}),
    });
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
  data: { stock?: number; avgCost?: number | null; group?: string; brand?: string };
}

/**
 * An item still in an old group: its new group, and the Global brand for a hose. The user's own
 * groups are kept (only their spaces are tidied).
 */
export function groupFix(item: Pick<StockItem, 'group' | 'brand' | 'isService'>): { group?: string; brand?: string } {
  // No group at all is shown as Others: nothing to write
  if (!(item.group || '').trim()) return {};
  const group = normalizeGroup(item.group);
  if (group === item.group) return {};
  return group === HOSE_GROUP && !item.isService && !(item.brand || '').trim() ? { group, brand: HOSE_BRAND } : { group };
}

/** Items whose stored stock / average cost differ from their lines, or that are still in an old group. */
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
    const data: StockSyncUpdate['data'] = groupFix(item);
    if (item.isService) {
      if (Object.keys(data).length) updates.push({ id: item.id, data });
      continue;
    }
    const { stock, avgCost } = summarizeMoves(byItem.get(item.id) ?? [], Number(item.buyPrice) || 0);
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
  if (kind === 'service') return OTHERS_GROUP;
  const n = name.toLowerCase();
  // JCB parts and oils have their own groups
  const jcb = /\bjcb\b/.test(n);
  // Bucket teeth and their adaptors are machine spares, not hose fittings
  if (/\bgreases?\b/.test(n)) return jcb ? JCB_LUBRICANTS_GROUP : GREASE_GROUP;
  if (/\b(teeth|tooth|bucket)\b/.test(n)) return jcb ? JCB_SPARES_GROUP : 'Spares';
  if (/\b(oils?|lubricants?|servo|hydrol|coolant)\b/.test(n)) return jcb ? JCB_LUBRICANTS_GROUP : 'Lubricants';
  if (/\b(ferrules?|fittings?|nipples?|elbows?|unions?|connectors?|couplings?|jic|bsp|adapt[eo]rs?|edaptor)\b/.test(n)) return 'Fittings';
  if (HOSE_WORDS.test(n) || MADE_TO_LENGTH.test(n)) return HOSE_GROUP;
  if (
    /\b(seals?|o ?rings?|orings?|gaskets?|kits?|pumps?|valves?|cylinders?|motors?|teeth|tooth|bolts?|nuts?|keys?|switch\w*|shafts?|locks?|koller|collars?|rollers?|washers?|handles?|plates?|bearings?|pins?|bush\w*|cutter)\b/.test(
      n
    )
  ) {
    return jcb ? JCB_SPARES_GROUP : 'Spares';
  }
  return jcb ? JCB_SPARES_GROUP : OTHERS_GROUP;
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
