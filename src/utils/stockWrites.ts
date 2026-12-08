/**
 * Saving stock changes. Every change is saved on the phone at once (offline too) and uploaded
 * when the internet is back — same as the ledger (see offlineWrites.ts).
 *
 * A stock line and the item's stored stock are written in ONE batch, with the stock changed by
 * `increment`, so two phones selling the same item at the same time both count. The background
 * stock sync (useStockSync) re-adds the lines once online and corrects any difference.
 */
import { arrayUnion, collection, doc, getDocs, increment, query, where, writeBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { saveInBackground } from './offlineWrites';
import {
  HOSE_BRAND,
  HOSE_GROUP,
  OTHERS_GROUP,
  STOCK_ITEMS,
  STOCK_MOVES,
  nextAverageCost,
  round2,
  round3,
  stockChangeByItem,
  type StockItem,
  type StockLineInput,
  type StockMove,
  type StockMoveType,
} from './stock';

const BATCH_SIZE = 450; // Firestore limit is 500 writes per batch

/** Item card fields that are typed in the form (no stock figures). */
export type StockItemFields = Omit<StockItem, 'id' | 'userId' | 'stock' | 'avgCost' | 'createdAt' | 'updatedAt'>;

/** Firestore does not accept `undefined`, so those (and NaN) are left out; texts are trimmed. */
function cleanFields<T extends Record<string, any>>(fields: T): Partial<T> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) continue;
    out[key] = typeof value === 'string' ? value.trim() : value;
  }
  return out as Partial<T>;
}

export interface OpeningStock {
  qty: number;
  unitCost?: number;
  date: Date;
}

type Batch = ReturnType<typeof writeBatch>;

/**
 * New item, with its opening stock line when a count was typed. Returns the new item's id.
 * With `inBatch` it is only added to that batch (saved with it).
 */
export function createStockItem(userId: string, fields: StockItemFields, opening?: OpeningStock | null, inBatch?: Batch): string {
  const now = new Date();
  const batch = inBatch ?? writeBatch(db);
  const itemRef = doc(collection(db, STOCK_ITEMS));
  const qty = opening && !fields.isService ? round3(opening.qty) : 0;
  const cost = opening?.unitCost && opening.unitCost > 0 ? round2(opening.unitCost) : undefined;
  batch.set(itemRef, {
    ...cleanFields(fields),
    userId,
    stock: qty,
    avgCost: qty > 0 && cost ? cost : null,
    createdAt: now,
    updatedAt: now,
  });
  if (qty !== 0 && opening) {
    batch.set(doc(collection(db, STOCK_MOVES)), {
      ...cleanFields({ unitCost: cost }),
      userId,
      itemId: itemRef.id,
      type: 'opening',
      qty,
      date: opening.date,
      createdAt: now,
    });
  }
  if (!inBatch) saveInBackground(batch.commit(), 'item');
  return itemRef.id;
}

/** Buying price per unit kept on a card: 4 decimals (₹3,500 a 26 L can = ₹134.6154 / L) */
export const cardBuyPrice = (unitCost: number) => Math.round(unitCost * 10000) / 10000;

/**
 * The cards' buying price becomes the one on the latest bill (per their own unit, before GST),
 * in the bill's batch. A card made with a wrong price (a misread bill) is put right this way.
 */
export function stageBuyPrices(
  batch: Batch,
  lines: { itemId: string; unitCost?: number }[],
  itemsById: Map<string, Pick<StockItem, 'buyPrice' | 'isService'>>
): void {
  const now = new Date();
  const latest = new Map<string, number>();
  lines.forEach((l) => {
    if (l.itemId && (l.unitCost ?? 0) > 0) latest.set(l.itemId, cardBuyPrice(l.unitCost as number));
  });
  latest.forEach((price, itemId) => {
    const item = itemsById.get(itemId);
    if (!item || item.isService || Math.abs((Number(item.buyPrice) || 0) - price) < 0.005) return;
    batch.update(doc(db, STOCK_ITEMS, itemId), { buyPrice: price, updatedAt: now });
  });
}

/** One item line of a bill put into stock without a vendor: in the item's own unit. */
export interface BillStockIn {
  item: StockItem;
  qty: number;
  unitCost: number;
}

/**
 * Stock in from a bill (no vendor's account): a "Stock in" line per item, bought at the bill's
 * price, the items' stock and average cost, and their buying price — all in one batch (with the
 * new items, when `batch` already has them).
 */
export function stockInFromBill(userId: string, lines: BillStockIn[], bill: { billNo?: string; date: Date }, batch: Batch = writeBatch(db)): number {
  const now = new Date();
  const note = bill.billNo ? `Bill ${bill.billNo}` : 'From a bill';
  // The same item twice on a bill: its stock and average cost run on
  const running = new Map<string, StockItem>();
  const added = new Map<string, number>();
  let count = 0;
  for (const line of lines) {
    const qty = round3(line.qty);
    if (!(qty > 0) || line.item.isService) continue;
    const item = running.get(line.item.id) ?? line.item;
    const cost = line.unitCost > 0 ? round2(line.unitCost) : undefined;
    batch.set(doc(collection(db, STOCK_MOVES)), {
      ...cleanFields({ unitCost: cost, reason: 'Bought', note }),
      userId,
      itemId: item.id,
      type: 'in',
      qty,
      date: bill.date,
      createdAt: now,
    });
    running.set(item.id, { ...item, stock: (Number(item.stock) || 0) + qty, avgCost: cost ? nextAverageCost(item, qty, cost) : item.avgCost });
    added.set(item.id, round3((added.get(item.id) ?? 0) + qty));
    count += 1;
  }
  running.forEach((item, itemId) => {
    const update: Record<string, any> = { stock: increment(added.get(itemId) ?? 0), updatedAt: now };
    if (typeof item.avgCost === 'number') update.avgCost = item.avgCost;
    batch.update(doc(db, STOCK_ITEMS, itemId), update);
  });
  stageBuyPrices(
    batch,
    lines.map((l) => ({ itemId: l.item.id, unitCost: l.unitCost })),
    new Map(lines.map((l) => [l.item.id, l.item]))
  );
  saveInBackground(batch.commit(), 'stock entry');
  return count;
}

/** Edits an item card (stock figures are never typed: they come from the lines). */
export function updateStockItem(itemId: string, fields: StockItemFields): void {
  const batch = writeBatch(db);
  batch.update(doc(db, STOCK_ITEMS, itemId), { ...cleanFields(fields), updatedAt: new Date() });
  saveInBackground(batch.commit(), 'item');
}

/** Deletes an item and all its stock lines. */
export function deleteStockItem(itemId: string, moves: StockMove[]): void {
  const refs = [doc(db, STOCK_ITEMS, itemId), ...moves.map((m) => doc(db, STOCK_MOVES, m.id))];
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    refs.slice(i, i + BATCH_SIZE).forEach((ref) => batch.delete(ref));
    saveInBackground(batch.commit(), 'deletion');
  }
}

export interface NewStockMove {
  type: StockMoveType;
  /** + in, − out */
  qty: number;
  unitCost?: number;
  reason?: string;
  note?: string;
  date: Date;
}

/** Adds a stock line and changes the item's stock by the same amount. */
export function addStockMove(userId: string, item: StockItem, move: NewStockMove): void {
  const qty = round3(move.qty);
  if (!qty) return;
  const cost = move.unitCost && move.unitCost > 0 && qty > 0 ? round2(move.unitCost) : undefined;
  const batch = writeBatch(db);
  batch.set(doc(collection(db, STOCK_MOVES)), {
    ...cleanFields({ unitCost: cost, reason: move.reason, note: move.note }),
    userId,
    itemId: item.id,
    type: move.type,
    qty,
    date: move.date,
    createdAt: new Date(),
  });
  const itemUpdate: Record<string, any> = { stock: increment(qty), updatedAt: new Date() };
  if (cost) {
    // The item's own buying price is left as typed: it values stock counted without a price
    itemUpdate.avgCost = nextAverageCost(item, qty, cost);
  }
  batch.update(doc(db, STOCK_ITEMS, item.id), itemUpdate);
  saveInBackground(batch.commit(), 'stock entry');
}

/** Deletes a stock line and takes its effect back out of the item's stock. */
export function deleteStockMove(item: StockItem, move: StockMove): void {
  const batch = writeBatch(db);
  batch.delete(doc(db, STOCK_MOVES, move.id));
  batch.update(doc(db, STOCK_ITEMS, item.id), {
    stock: increment(-round3(Number(move.qty) || 0)),
    updatedAt: new Date(),
  });
  saveInBackground(batch.commit(), 'deletion');
}

// ---------------------------------------------------------------------------------------------
// Stock lines made by bills (vendor bill, invoice, counter sale)
// ---------------------------------------------------------------------------------------------

/** The bill a set of stock lines belongs to. */
export interface StockRef {
  collection: 'vendor_transactions' | 'transactions' | 'invoices' | 'counter_sales';
  id: string;
  /** "Invoice INV/2026-27/012 · Ramesh" */
  label: string;
  type: 'purchase' | 'sale' | 'counter';
  date: Date;
}

/** The stock lines a bill made earlier (to replace them when the bill is edited or deleted). */
export async function getStockLinesForRef(userId: string, refId: string): Promise<StockMove[]> {
  const snap = await getDocs(query(collection(db, STOCK_MOVES), where('userId', '==', userId), where('refId', '==', refId)));
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
}

/**
 * Puts a bill's stock lines into the bill's own batch, so the bill and its stock change together:
 * its old lines are removed, the new ones added, and each item's stock changes by the difference.
 * Items no longer in the list (deleted) are skipped, so the bill still saves.
 */
export function stageStockLinesForRef(
  batch: ReturnType<typeof writeBatch>,
  userId: string,
  ref: StockRef,
  lines: StockLineInput[],
  oldMoves: StockMove[],
  itemsById: Map<string, StockItem>
): void {
  const now = new Date();
  const kept = lines.filter((l) => {
    const item = itemsById.get(l.itemId);
    return item && !item.isService && round3(l.qty) !== 0;
  });
  oldMoves.forEach((m) => batch.delete(doc(db, STOCK_MOVES, m.id)));
  kept.forEach((l) => {
    batch.set(doc(collection(db, STOCK_MOVES)), {
      ...cleanFields({
        unitCost: l.unitCost && l.unitCost > 0 ? round2(l.unitCost) : undefined,
        unitPrice: l.unitPrice && l.unitPrice > 0 ? round2(l.unitPrice) : undefined,
      }),
      userId,
      itemId: l.itemId,
      type: ref.type,
      qty: round3(l.qty),
      refCollection: ref.collection,
      refId: ref.id,
      refLabel: ref.label,
      date: ref.date,
      createdAt: now,
    });
  });
  stockChangeByItem(oldMoves, kept).forEach((change, itemId) => {
    const item = itemsById.get(itemId);
    if (!item || change === 0) return;
    const update: Record<string, any> = { stock: increment(change), updatedAt: now };
    // Purchases at a price: the average buying cost (shown at once; the stock sync confirms it)
    const bought = kept.find((l) => l.itemId === itemId && l.qty > 0 && (l.unitCost ?? 0) > 0);
    if (ref.type === 'purchase' && bought && change > 0) update.avgCost = nextAverageCost(item, change, bought.unitCost as number);
    batch.update(doc(db, STOCK_ITEMS, itemId), update);
  });
}

/** A bill was deleted: its stock lines go too, and the stock comes back. */
export async function removeStockLinesForRef(userId: string, refId: string, itemsById: Map<string, StockItem>): Promise<void> {
  const oldMoves = await getStockLinesForRef(userId, refId);
  if (!oldMoves.length) return;
  const batch = writeBatch(db);
  oldMoves.forEach((m) => batch.delete(doc(db, STOCK_MOVES, m.id)));
  stockChangeByItem(oldMoves, []).forEach((change, itemId) => {
    if (change !== 0 && itemsById.has(itemId)) {
      batch.update(doc(db, STOCK_ITEMS, itemId), { stock: increment(change), updatedAt: new Date() });
    }
  });
  saveInBackground(batch.commit(), 'stock lines');
}

// ---------------------------------------------------------------------------------------------
// Counter sales (cash / UPI, no customer, no bill)
// ---------------------------------------------------------------------------------------------

export const COUNTER_SALES = 'counter_sales';

/** "2026-12-03" in the phone's own time zone: today's counter sales are read by this day. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export interface CounterSaleLine {
  itemId: string;
  name: string;
  /** In the item's unit */
  quantity: number;
  unit: string;
  /** Per unit, as charged (GST included) */
  price: number;
  total: number;
}

/** Saves a counter sale; its stock items go out of stock in the same batch. Returns its id. */
export function saveCounterSale(
  userId: string,
  lines: CounterSaleLine[],
  paidBy: 'cash' | 'upi',
  itemsById: Map<string, StockItem>
): string {
  const now = new Date();
  const ref = doc(collection(db, COUNTER_SALES));
  const total = round2(lines.reduce((sum, l) => sum + l.total, 0));
  const batch = writeBatch(db);
  batch.set(ref, { userId, date: now, day: dayKey(now), items: lines, total, paidBy, createdAt: now });
  stageStockLinesForRef(
    batch,
    userId,
    { collection: 'counter_sales', id: ref.id, label: `Counter sale · ${paidBy === 'upi' ? 'UPI' : 'Cash'}`, type: 'counter', date: now },
    lines.map((l) => ({ itemId: l.itemId, qty: -l.quantity, unitPrice: l.price })),
    [],
    itemsById
  );
  saveInBackground(batch.commit(), 'counter sale');
  return ref.id;
}

/** Deletes a counter sale; its items come back into stock. */
export async function deleteCounterSale(userId: string, saleId: string, itemsById: Map<string, StockItem>): Promise<void> {
  const oldMoves = await getStockLinesForRef(userId, saleId);
  const batch = writeBatch(db);
  batch.delete(doc(db, COUNTER_SALES, saleId));
  stageStockLinesForRef(
    batch,
    userId,
    { collection: 'counter_sales', id: saleId, label: '', type: 'counter', date: new Date() },
    [],
    oldMoves,
    itemsById
  );
  saveInBackground(batch.commit(), 'deletion');
}

/** Adds many items at once (the starting list from old invoices). */
export function createStockItems(userId: string, list: StockItemFields[]): void {
  createStockItemsWithCounts(userId, list.map((fields) => ({ fields })), new Date());
}

/**
 * Adds many items at once, each with an optional count typed with it ("Hose 1/2 R2, 50"):
 * the count becomes the item's opening stock line.
 */
export function createStockItemsWithCounts(
  userId: string,
  list: { fields: StockItemFields; openingQty?: number }[],
  date: Date
): void {
  const now = new Date();
  // Up to 2 writes per item (item + opening line)
  const perBatch = Math.floor(BATCH_SIZE / 2);
  for (let i = 0; i < list.length; i += perBatch) {
    const batch = writeBatch(db);
    list.slice(i, i + perBatch).forEach(({ fields, openingQty }) => {
      const itemRef = doc(collection(db, STOCK_ITEMS));
      const qty = !fields.isService && openingQty && openingQty > 0 ? round3(openingQty) : 0;
      // A buying price typed with the count values the opening stock
      const cost = qty > 0 && Number(fields.buyPrice) > 0 ? round2(Number(fields.buyPrice)) : undefined;
      batch.set(itemRef, {
        ...cleanFields(fields),
        userId,
        stock: qty,
        avgCost: cost ?? null,
        createdAt: now,
        updatedAt: now,
      });
      if (qty > 0) {
        batch.set(doc(collection(db, STOCK_MOVES)), {
          ...cleanFields({ unitCost: cost }),
          userId,
          itemId: itemRef.id,
          type: 'opening',
          qty,
          date,
          createdAt: now,
        });
      }
    });
    saveInBackground(batch.commit(), 'items');
  }
}

/**
 * Today's counts for many items: one adjustment line ("Stock count") for each item whose count
 * differs from what the app shows. Returns how many items changed.
 */
export function saveStockCounts(userId: string, counts: { item: StockItem; counted: number }[], date: Date): number {
  const now = new Date();
  const changes = counts
    .filter(({ item }) => !item.isService)
    .map(({ item, counted }) => ({ item, diff: round3(counted - (Number(item.stock) || 0)) }))
    .filter(({ diff }) => diff !== 0);
  const perBatch = Math.floor(BATCH_SIZE / 2); // line + item per change
  for (let i = 0; i < changes.length; i += perBatch) {
    const batch = writeBatch(db);
    changes.slice(i, i + perBatch).forEach(({ item, diff }) => {
      batch.set(doc(collection(db, STOCK_MOVES)), {
        userId,
        itemId: item.id,
        type: 'adjust',
        qty: diff,
        reason: 'Stock count',
        date,
        createdAt: now,
      });
      batch.update(doc(db, STOCK_ITEMS, item.id), { stock: increment(diff), updatedAt: now });
    });
    saveInBackground(batch.commit(), 'counts');
  }
  return changes.length;
}

/**
 * Moves many items to a group. Lubricants / Spares / Hose / Fittings are stock items; Others
 * keeps services as services. Hoses without a brand get the Global brand.
 */
export function setItemsGroup(items: Pick<StockItem, 'id' | 'brand'>[], group: string): void {
  const now = new Date();
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    items.slice(i, i + BATCH_SIZE).forEach((item) =>
      batch.update(doc(db, STOCK_ITEMS, item.id), {
        group,
        ...(group === OTHERS_GROUP ? {} : { isService: false }),
        ...(group === HOSE_GROUP && !(item.brand || '').trim() ? { brand: HOSE_BRAND } : {}),
        updatedAt: now,
      })
    );
    saveInBackground(batch.commit(), 'items');
  }
}

/**
 * Remembers the names items have on vendor bills read from PDFs, so the next bill from that
 * vendor matches them by itself.
 */
export function rememberBillNames(names: { itemId: string; billName: string }[]): void {
  if (!names.length) return;
  const batch = writeBatch(db);
  names.forEach(({ itemId, billName }) =>
    batch.update(doc(db, STOCK_ITEMS, itemId), { billNames: arrayUnion(billName.trim()), updatedAt: new Date() })
  );
  saveInBackground(batch.commit(), 'items');
}

/** Deletes many items with all their stock lines. Returns how many lines were deleted too. */
export async function deleteStockItems(userId: string, itemIds: string[]): Promise<number> {
  // The same one-item query the item page uses (userId is required by the security rules)
  const snaps = await Promise.all(
    itemIds.map((id) =>
      getDocs(query(collection(db, STOCK_MOVES), where('userId', '==', userId), where('itemId', '==', id)))
    )
  );
  const moveRefs = snaps.flatMap((snap) => snap.docs.map((d) => d.ref));
  const refs = [...moveRefs, ...itemIds.map((id) => doc(db, STOCK_ITEMS, id))];
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    refs.slice(i, i + BATCH_SIZE).forEach((ref) => batch.delete(ref));
    saveInBackground(batch.commit(), 'deletion');
  }
  return moveRefs.length;
}
