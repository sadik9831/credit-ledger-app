import { useMemo } from 'react';
import { useBusiness } from '../context/BusinessContext';
import { allStockGroups, type StockItem } from '../utils/stock';

/** Every stock group in order: the shop's groups, the user's own groups (saved or on items), Others. */
export function useStockGroups(items: Pick<StockItem, 'group'>[]): string[] {
  const { profile } = useBusiness();
  const saved = profile.stockGroups;
  return useMemo(() => allStockGroups(items, saved ?? []), [items, saved]);
}
