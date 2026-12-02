import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { STOCK_ITEMS, sortItemsByName, type StockItem } from '../utils/stock';

/** The user's stock items (live, from the phone's copy first), sorted by name. */
export function useStockItems(userId?: string, enabled = true): StockItem[] {
  const [items, setItems] = useState<StockItem[]>([]);
  useEffect(() => {
    if (!userId || !enabled) return;
    const unsubscribe = onSnapshot(query(collection(db, STOCK_ITEMS), where('userId', '==', userId)), (snapshot) => {
      setItems(sortItemsByName(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as StockItem)));
    });
    return unsubscribe;
  }, [userId, enabled]);
  return items;
}
