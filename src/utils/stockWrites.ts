/**
 * Saving stock changes. Every change is saved on the phone at once (offline too) and uploaded
 * when the internet is back — same as the ledger (see offlineWrites.ts).
 *
 * A stock line and the item's stored stock are written in ONE batch, with the stock changed by
 * `increment`, so two phones selling the same item at the same time both count. The background
 * stock sync (useStockSync) re-adds the lines once online and corrects any difference.
 */
import { collection, doc, getDocs, increment, query, where, writeBatch } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { saveInBackground } from './offlineWrites';
import {
  SERVICE_GROUP,
  STOCK_ITEMS,
  STOCK_MOVES,
  nextAverageCost,
  round2,
  round3,
  type StockItem,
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

/** New item, with its opening stock line when a count was typed. Returns the new item's id. */
export function createStockItem(userId: string, fields: StockItemFields, opening?: OpeningStock | null): string {
  const now = new Date();
  const batch = writeBatch(db);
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
  saveInBackground(batch.commit(), 'item');
  return itemRef.id;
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
      batch.set(itemRef, {
        ...cleanFields(fields),
        userId,
        stock: qty,
        avgCost: null,
        createdAt: now,
        updatedAt: now,
      });
      if (qty > 0) {
        batch.set(doc(collection(db, STOCK_MOVES)), {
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
 * Moves many items to a group. "Services" makes them services (a price, no stock counted);
 * any other group makes them stock items.
 */
export function setItemsGroup(itemIds: string[], group: string): void {
  const now = new Date();
  for (let i = 0; i < itemIds.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    itemIds.slice(i, i + BATCH_SIZE).forEach((id) =>
      batch.update(doc(db, STOCK_ITEMS, id), { group, isService: group === SERVICE_GROUP, updatedAt: now })
    );
    saveInBackground(batch.commit(), 'items');
  }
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
