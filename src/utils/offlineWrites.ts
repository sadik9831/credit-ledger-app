/**
 * Offline-first saving.
 *
 * Firestore keeps a copy of the ledger on the phone. Every change is applied to that copy
 * immediately (lists, ledgers and balances update at once) and uploaded automatically when the
 * internet is back, even if the app was closed in between.
 *
 * The promise a write returns, however, only settles once the SERVER confirms it. Awaiting it
 * while offline would leave the screen stuck until the phone reconnects, so screens start their
 * writes with `saveInBackground` and carry on straight away.
 */
import { Alert } from 'react-native';
import { doc, increment, updateDoc } from '../firebase/firestore';
import { db } from '../firebaseConfig';
import { toMillis } from './contactMatching';
import { partyCollection, type LedgerKind } from './ledgerSync';

/**
 * Starts a write without waiting for the server. If the server later rejects it
 * (e.g. permission denied), the user is told the change was not saved.
 */
export function saveInBackground(write: Promise<unknown>, what: string): void {
  write.catch((error) => {
    console.error(`Saving ${what} failed:`, error);
    const message = error instanceof Error ? error.message : String(error);
    Alert.alert('Not Saved', `The ${what} could not be saved.\n\n${message}`);
  });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** How a transaction changes its customer's / vendor's balance: credit or bill +, payment −. */
export function balanceEffect(kind: LedgerKind, t?: { type?: string; amount?: number } | null): number {
  if (!t) return 0;
  const amount = Number(t.amount) || 0;
  if (t.type === kind.creditType) return amount;
  if (t.type === 'payment') return -amount;
  return 0;
}

/**
 * Updates a customer's / vendor's stored balance right away, so the directory and dashboard
 * show the change instantly, offline too. Once online, the background ledger sync recalculates
 * the exact figures from all transactions, so this only needs to be a close preview.
 *
 *   balance — change in balance (see `balanceEffect`)
 *   count   — change in number of transactions (+1 added, −1 deleted)
 *   date    — date of an added/edited transaction; stored as "last activity" if it is newer
 */
export function previewPartyBalance(
  kind: LedgerKind,
  party: { id?: string; lastTransactionAt?: any } | null | undefined,
  change: { balance?: number; count?: number; date?: Date }
): void {
  if (!party?.id) return;
  const data: Record<string, any> = {};
  const delta = round2(change.balance ?? 0);
  if (delta !== 0) data.currentBalance = increment(delta);
  if (change.count) data.txnCount = increment(change.count);
  if (change.date && change.date.getTime() > toMillis(party.lastTransactionAt)) {
    data.lastTransactionAt = change.date;
  }
  if (Object.keys(data).length === 0) return;
  // Never blocks or fails the transaction itself: the ledger sync corrects any difference
  updateDoc(doc(db, partyCollection(kind), party.id), data).catch((error) =>
    console.warn('Balance preview not saved (ledger sync will correct it):', error)
  );
}
