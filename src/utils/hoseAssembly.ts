/**
 * Hose assembly (Stock Stage 3): a hose cut to length with a fitting crimped on each end (the
 * shop's fittings include their ferrule). On the bill it is one line ("Hose assembly 1/2" R2 ×
 * 4 ft"); behind it every part goes out of stock: the hose by its length, and each end's fitting.
 * Bills made before 2026-12-16 may also have separate ferrule parts; they still read and count.
 */
import {
  FT_PER_M,
  HOSE_GROUP,
  gstRateOf,
  itemCost,
  round2,
  round3,
  sameGroup,
  sellPack,
  sellPriceFor,
  type StockItem,
  type StockLineInput,
} from './stock';

export type AssemblyRole = 'hose' | 'fitting' | 'ferrule';

/** One part of an assembly: how much of a stock item ONE assembly takes, in the item's own unit. */
export interface AssemblyPart {
  itemId: string;
  name: string;
  qty: number;
  role: AssemblyRole;
}

/** How the hose length is typed: feet (the usual), inches or metres. */
export type LengthUnit = 'ft' | 'in' | 'm';
export const LENGTH_UNITS: { key: LengthUnit; label: string }[] = [
  { key: 'ft', label: 'Feet' },
  { key: 'in', label: 'Inches' },
  { key: 'm', label: 'Metres' },
];

/** Saved on the bill line: what one assembly is made of. */
export interface HoseAssembly {
  /** Hose length in feet (always; older bills have only this) */
  lengthFt: number;
  /** The length as typed, and its unit (18 in, 1.5 m); none = feet */
  length?: number;
  unit?: LengthUnit;
  parts: AssemblyPart[];
  /** Crimping / making charge per assembly, inside the price (no stock) */
  charge?: number;
}

export const isHoseItem = (item: Pick<StockItem, 'group' | 'isService'>) => !item.isService && sameGroup(item.group, HOSE_GROUP);

/** A length in feet: 18 in → 1.5, 1 m → 3.281. */
export function toFeet(length: number, unit: LengthUnit = 'ft'): number {
  return unit === 'in' ? length / 12 : unit === 'm' ? length * FT_PER_M : length;
}

// ---------------------------------------------------------------------------------------------
// Sizes and types read from names ("Hose 1/2" R2", "HYD HOSE 1/2 2SN", "Ferrule 3/4" 4SH")
// ---------------------------------------------------------------------------------------------

/** "1/2", "1-1/4", "1" — the size in inches, from the size box or the name; '' when none. */
export function sizeOf(item: Pick<StockItem, 'name' | 'size'>): string {
  for (const text of [item.size, item.name]) {
    const t = String(text || '');
    // 1.1/4"  1-1/4  1 1/4"
    const mixed = t.match(/(?:^|[^\d/])(\d)\s*[.\- ]\s*(\d\/\d{1,2})(?!\d)/);
    if (mixed) return `${mixed[1]}-${mixed[2]}`;
    const frac = t.match(/(?:^|[^\d/.])(\d\/\d{1,2})(?![\d/])/);
    if (frac) return frac[1];
    // 1"  2 inch
    const whole = t.match(/(?:^|[^\d/.])(\d)\s*(?:"|''|inch\b|in\b)/i);
    if (whole) return whole[1];
  }
  return '';
}

/** Hose type: R1, R2, R12, R13, R15, 1SN, 2SN, 4SH, 4SP … (upper case); '' when none. */
export function hoseTypeOf(item: Pick<StockItem, 'name' | 'size'>): string {
  const m = `${item.name || ''} ${item.size || ''}`.match(/(?:^|[^A-Z0-9])(R\d{1,2}(?:AT)?|[1-4]S[NHPCT])(?![A-Z0-9])/i);
  return m ? m[1].toUpperCase() : '';
}

/** "1/2" R2" for the line name */
export function hoseLabel(hose: Pick<StockItem, 'name' | 'size'>): string {
  const size = sizeOf(hose);
  return [size && `${size}"`, hoseTypeOf(hose)].filter(Boolean).join(' ');
}

/** Items that can be an end fitting: anything but hoses and services; this size first, then Fittings. */
export function fittingChoices(items: StockItem[], hose?: Pick<StockItem, 'name' | 'size'>): StockItem[] {
  const size = hose ? sizeOf(hose) : '';
  return items
    .filter((i) => !i.isService && !isHoseItem(i))
    .sort((a, b) => {
      const sa = size && sizeOf(a) === size ? 0 : 1;
      const sb = size && sizeOf(b) === size ? 0 : 1;
      const fa = sameGroup(a.group, 'Fittings') ? 0 : 1;
      const fb = sameGroup(b.group, 'Fittings') ? 0 : 1;
      return sa - sb || fa - fb || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
    });
}

// ---------------------------------------------------------------------------------------------
// Parts, price and name
// ---------------------------------------------------------------------------------------------

/**
 * The hose's length in its own unit: metres for a hose counted in metres (1.5 m typed stays 1.5),
 * else feet (18 in → 1.5 ft).
 */
export function hoseQty(hose: Pick<StockItem, 'unit'>, length: number, unit: LengthUnit = 'ft'): number {
  if (hose.unit === 'm') return round3(unit === 'm' ? length : toFeet(length, unit) / FT_PER_M);
  return round3(toFeet(length, unit));
}

/** What one assembly takes out of stock; the same fitting on both ends is one part × 2. */
export function assemblyParts(
  hose: StockItem,
  length: number,
  unit: LengthUnit,
  fittingIds: (string | undefined)[],
  itemsById: Map<string, StockItem>
): AssemblyPart[] {
  const parts: AssemblyPart[] = [{ itemId: hose.id, name: hose.name, qty: hoseQty(hose, length, unit), role: 'hose' }];
  fittingIds.forEach((id) => {
    const item = id ? itemsById.get(id) : undefined;
    if (!item) return;
    const same = parts.find((p) => p.itemId === item.id && p.role === 'fitting');
    if (same) same.qty += 1;
    else parts.push({ itemId: item.id, name: item.name, qty: 1, role: 'fitting' });
  });
  return parts;
}

/** The assembly saved on the line: the length in feet, and as typed when not feet. */
export function makeAssembly(length: number, unit: LengthUnit, parts: AssemblyPart[], charge: number): HoseAssembly {
  return {
    lengthFt: round2(toFeet(length, unit)),
    ...(unit !== 'ft' ? { length: round2(length), unit } : {}),
    parts,
    ...(charge > 0 ? { charge: round2(charge) } : {}),
  };
}

/** The card's selling price per the item's own unit (an oil sold by the can: per litre). */
export function cardPricePerUnit(item: StockItem, includeGst: boolean): number {
  const price = sellPriceFor(item, includeGst);
  return price / (sellPack(item)?.qty ?? 1);
}

/** Price of one assembly from the cards: hose by its length + the fittings + the charge, to the rupee. */
export function suggestedAssemblyPrice(
  assembly: Pick<HoseAssembly, 'parts' | 'charge'>,
  itemsById: Map<string, StockItem>,
  includeGst: boolean
): number {
  const parts = assembly.parts.reduce((sum, p) => {
    const item = itemsById.get(p.itemId);
    return sum + (item ? p.qty * cardPricePerUnit(item, includeGst) : 0);
  }, 0);
  return Math.round(parts + (Number(assembly.charge) || 0));
}

/** "4 ft", "18 in", "1.5 m" */
export const lengthText = (length: number, unit: LengthUnit = 'ft') => `${round2(length)} ${unit}`;

/** A saved assembly's length as it was typed ("18 in"; older bills: "4 ft"). */
export const assemblyLengthText = (assembly: Pick<HoseAssembly, 'lengthFt' | 'length' | 'unit'>) =>
  assembly.unit && assembly.unit !== 'ft' && Number(assembly.length) > 0
    ? lengthText(Number(assembly.length), assembly.unit)
    : lengthText(assembly.lengthFt);

/** "Hose assembly 1/2" R2 × 4 ft" (or "× 18 in", "× 1.5 m") */
export function assemblyName(hose: Pick<StockItem, 'name' | 'size'>, length: number, unit: LengthUnit = 'ft'): string {
  const label = hoseLabel(hose);
  return `Hose assembly ${label ? `${label} ` : ''}× ${lengthText(length, unit)}`;
}

/** "Hose 1/2" R2 4 ft · 2 × JIC 1/2" · ₹50 crimping" — what the line is made of. */
export function assemblySummary(assembly: HoseAssembly): string {
  const bits = assembly.parts.map((p) =>
    p.role === 'hose' ? `${p.name} ${assemblyLengthText(assembly)}` : `${p.qty > 1 ? `${p.qty} × ` : ''}${p.name}`
  );
  if (Number(assembly.charge) > 0) bits.push(`₹${round2(Number(assembly.charge))} crimping`);
  return bits.join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Stock lines behind the bill line
// ---------------------------------------------------------------------------------------------

/**
 * The stock lines of `count` assemblies sold at `price` each: every part goes out of stock, and
 * the price is shared out over the parts by their card prices (by cost when no card has a price,
 * else evenly), so the profit report sees the whole sale. `netOf` gives a part's price before
 * GST from its share of the price.
 */
export function assemblyStockLines(
  assembly: Pick<HoseAssembly, 'parts'>,
  count: number,
  price: number,
  itemsById: Map<string, StockItem>,
  netOf: (unitPrice: number, item: StockItem) => number,
  includeGst = true
): StockLineInput[] {
  const parts = assembly.parts
    .map((p) => ({ part: p, item: itemsById.get(p.itemId) }))
    .filter((x): x is { part: AssemblyPart; item: StockItem } => !!x.item && !x.item.isService && x.part.qty > 0);
  if (!parts.length || !(count > 0)) return [];
  const byCard = parts.map(({ part, item }) => part.qty * cardPricePerUnit(item, includeGst));
  const byCost = parts.map(({ part, item }) => part.qty * itemCost(item));
  const weights = byCard.some((w) => w > 0) ? byCard : byCost.some((w) => w > 0) ? byCost : parts.map(() => 1);
  const total = weights.reduce((s, w) => s + w, 0);
  return parts.map(({ part, item }, i) => {
    const unitPrice = price > 0 ? (price * weights[i]) / total / part.qty : 0;
    return {
      itemId: part.itemId,
      qty: -round3(part.qty * count),
      unitPrice,
      netPrice: unitPrice > 0 ? netOf(unitPrice, item) : 0,
      note: 'Hose assembly',
    };
  });
}

/** Counter sale prices include GST: a part's price before GST at its own GST rate. */
export const netOfGstInside = (unitPrice: number, item: StockItem) => unitPrice / (1 + gstRateOf(item) / 100);

/** A saved assembly as it came from the database (numbers as numbers, unknown parts dropped). */
export function readAssembly(raw: any): HoseAssembly | undefined {
  if (!raw || !Array.isArray(raw.parts)) return undefined;
  const parts: AssemblyPart[] = raw.parts
    .filter((p: any) => p && p.itemId && Number(p.qty) > 0)
    .map((p: any) => ({
      itemId: String(p.itemId),
      name: String(p.name || ''),
      qty: Number(p.qty),
      role: p.role === 'hose' || p.role === 'ferrule' ? p.role : 'fitting',
    }));
  if (!parts.length) return undefined;
  const unit: LengthUnit | undefined = raw.unit === 'in' || raw.unit === 'm' ? raw.unit : undefined;
  return {
    lengthFt: Number(raw.lengthFt) || 0,
    ...(unit && Number(raw.length) > 0 ? { length: Number(raw.length), unit } : {}),
    parts,
    ...(Number(raw.charge) > 0 ? { charge: Number(raw.charge) } : {}),
  };
}
