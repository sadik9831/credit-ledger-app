/**
 * Ledger sync: keeps every customer AND vendor transaction consistent.
 *
 *  1. Transaction numbers — each transaction gets a unique, per-user number:
 *       customers → CTN-0001, CTN-0002, …   vendors → VTN-0001, VTN-0002, …
 *     Existing transactions are numbered in ledger (date) order; new ones get the next number.
 *     Numbers written with an older prefix (TXN-/VTX-) are renamed, keeping the same digits.
 *  2. Payment split — each payment records exactly which credits/bills it settled and how much
 *     (`appliedToCredits`), recalculated from scratch so edits/deletes never leave stale splits.
 *       - Targeted payments settle their chosen purchase first.
 *       - Held purchases retain previous payments and skip new ones.
 *       - Automatic payments use the oldest eligible purchase first. Excess is an advance.
 *  3. Descriptions — auto-generated payment descriptions are rewritten from the split so they
 *     always reference transaction numbers and amounts. Descriptions the user typed are kept.
 *
 * All functions here are pure; `planLedgerSync` returns only the fields that actually changed,
 * so running it repeatedly is safe (idempotent).
 */
import { getTransactionTimestamp } from './dateFilters';
import { toMillis } from './contactMatching';

/** Describes one ledger (customers or vendors): where it lives and what its "credit" type is called. */
export interface LedgerKind {
  collection: 'transactions' | 'vendor_transactions';
  /** Field linking a transaction to its party */
  partyKey: 'customerId' | 'vendorId';
  /** Transaction type that creates an amount owed (customer credit / vendor purchase bill) */
  creditType: 'credit' | 'debit';
  prefix: string;
  /** Older prefixes still found on existing records; renamed to `prefix` (same digits) by the sync */
  legacyPrefixes: string[];
}

export const CUSTOMER_LEDGER: LedgerKind = {
  collection: 'transactions',
  partyKey: 'customerId',
  creditType: 'credit',
  prefix: 'CTN-', // Customer Transaction Number
  legacyPrefixes: ['TXN-'],
};

export const VENDOR_LEDGER: LedgerKind = {
  collection: 'vendor_transactions',
  partyKey: 'vendorId',
  creditType: 'debit',
  prefix: 'VTN-', // Vendor Transaction Number
  legacyPrefixes: ['VTX-'],
};

/** Backwards-compatible default (customer) prefix. */
export const TXN_PREFIX = CUSTOMER_LEDGER.prefix;

export const formatTxnNo = (seq: number, prefix: string = TXN_PREFIX) =>
  `${prefix}${String(seq).padStart(4, '0')}`;

export const parseTxnSeq = (txnNo?: string, prefix: string = TXN_PREFIX): number => {
  if (typeof txnNo !== 'string' || !txnNo.toUpperCase().startsWith(prefix)) return 0;
  const n = parseInt(txnNo.slice(prefix.length), 10);
  return isNaN(n) ? 0 : n;
};

/** Sequence number of a ledger transaction number, with the current or an older prefix (0 = none). */
export const ledgerSeq = (txnNo: string | undefined, kind: LedgerKind): number =>
  [kind.prefix, ...kind.legacyPrefixes].reduce((seq, p) => seq || parseTxnSeq(txnNo, p), 0);

const inr = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString('en-IN')}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface LedgerTransaction {
  id: string;
  customerId?: string;
  vendorId?: string;
  type: string;
  amount: number;
  description?: string;
  date?: any;
  createdAt?: any;
  invoiceNo?: string;
  txnNo?: string;
  targetCreditId?: string | null;
  paymentHold?: PaymentHold;
  autoDescription?: boolean;
  appliedToCredits?: any[];
  advanceAmount?: number;
}

export interface PaymentHold {
  /** Amount already received from each payment when this purchase was paused. */
  paidBy: Record<string, number>;
  /** Creation-time cutoff so release doesn't move later bills' payments backwards. */
  releasedAt?: number;
}

export function isOnHold(credit: { paymentHold?: PaymentHold }) {
  return !!credit.paymentHold && credit.paymentHold.releasedAt === undefined;
}

export function startPaymentHold(creditId: string, payments: LedgerResult['payments']): PaymentHold {
  const paidBy: Record<string, number> = {};
  for (const [id, payment] of Object.entries(payments)) {
    const allocation = payment.appliedToCredits.find(a => a.creditId === creditId);
    if (allocation) paidBy[id] = allocation.amountPaid;
  }
  return { paidBy };
}

export interface CreditAllocation {
  creditId: string;
  creditTxnNo?: string;
  creditAmount: number;
  amountPaid: number;
  remainingAfter: number;
  invoiceNo?: string;
}

export interface PaymentResult {
  appliedToCredits: CreditAllocation[];
  advanceAmount: number;
  targetCreditId?: string;
  autoDescription: boolean;
  description: string;
}

export interface LedgerResult {
  /** Split + description for every payment, by payment id */
  payments: Record<string, PaymentResult>;
  /** Amount still owed on every credit/bill, by credit id */
  remaining: Record<string, number>;
  dueNow: number;
  heldBalance: number;
  unusedAdvance: number;
}

/** When editing, make the amount of this payment available again, but
 * leave every other payment in the ledger. */
export function paymentChoices(
  transactions: LedgerTransaction[], ledger: LedgerResult, editingId: string | null
) {
  const editing = editingId ? ledger.payments[editingId] : undefined;
  const previouslyPaid = new Map(editing?.appliedToCredits.map(a => [a.creditId, a.amountPaid]));
  return transactions.flatMap(c => {
    if (c.type !== 'credit' || c.id === editingId) return [];
    const prior = previouslyPaid.get(c.id) ?? 0;
    const held = isOnHold(c);
    if (held && editing?.targetCreditId !== c.id) return [];
    const available = round2(held ? prior : ledger.remaining[c.id] + prior);
    return available > 0 ? [{ credit: c, available, held }] : [];
  });
}

/** Chronological ledger order: transaction date, then creation time, then id. */
export const compareLedgerOrder = (a: LedgerTransaction, b: LedgerTransaction) => {
  const ta = getTransactionTimestamp(a);
  const tb = getTransactionTimestamp(b);
  if (ta !== tb) return ta - tb;
  const ca = toMillis(a.createdAt);
  const cb = toMillis(b.createdAt);
  if (ca !== cb) return ca - cb;
  return a.id.localeCompare(b.id);
};

// Descriptions produced by the app itself (current and older versions) — safe to regenerate.
const AUTO_DESCRIPTION_PATTERNS = [
  /^$/,
  /^payment received$/i,
  /^payment received \(quick record\)$/i,
  /^payment made$/i,
  /^advance payment/i,
  /^full payment for/i,
  /^partial payment for/i,
  /^part payment for/i,
  /^payment of ₹/i,
  /^payment for invoice /i,
  /^payment for bill /i,
  /^payment for .*\(₹[\d,.]+\)$/i,
  /^payment split:/i,
];

export const looksAutoGenerated = (description?: string) => {
  const d = (description || '').trim();
  return AUTO_DESCRIPTION_PATTERNS.some(re => re.test(d));
};

/**
 * Detects the credit/bill a targeted payment ("Mark as Paid" / "Record Payment Made") was made for,
 * including payments created before `targetCreditId` existed:
 *  - customers: a single allocation for the full amount with a "Payment for …" description
 *  - vendors:   "Payment for Bill <no>" or "Payment for <bill description>" for the bill's full amount
 * Returns the target id and whether it was recognised from an app-written description.
 */
const detectTarget = (
  p: LedgerTransaction,
  credits: LedgerTransaction[]
): { id?: string; fromLegacyDescription: boolean } => {
  if (p.targetCreditId) return { id: p.targetCreditId, fromLegacyDescription: false };
  // An explicit switch to automatic allocation must override legacy descriptions.
  if (p.targetCreditId === null) return { fromLegacyDescription: false };

  const desc = (p.description || '').trim();
  const allocs = Array.isArray(p.appliedToCredits) ? p.appliedToCredits : [];
  if (
    allocs.length === 1 &&
    allocs[0]?.creditId &&
    Number(allocs[0].amountPaid) === Number(p.amount) &&
    /^payment for /i.test(desc)
  ) {
    return { id: allocs[0].creditId, fromLegacyDescription: false };
  }

  if (allocs.length === 0) {
    const billMatch = desc.match(/^payment for (?:bill|invoice) (.+)$/i);
    if (billMatch) {
      const no = billMatch[1].trim().toLowerCase();
      const bill = credits.find(c => (c.invoiceNo || '').trim().toLowerCase() === no);
      if (bill) return { id: bill.id, fromLegacyDescription: true };
    }
    const descMatch = desc.match(/^payment for (.+)$/i);
    if (descMatch) {
      const text = descMatch[1].trim().toLowerCase();
      const bill = credits.find(
        c =>
          (c.description || '').trim().toLowerCase() === text &&
          Number(c.amount) === Number(p.amount)
      );
      if (bill) return { id: bill.id, fromLegacyDescription: true };
    }
  }
  return { fromLegacyDescription: false };
};

/** Builds the human-readable description for a payment from its split. */
export function describePayment(allocs: CreditAllocation[], advance: number, amount: number): string {
  const label = (a: CreditAllocation) => a.creditTxnNo || (a.invoiceNo ? `Bill ${a.invoiceNo}` : 'credit');

  if (allocs.length === 0) {
    return `Advance payment of ${inr(amount)}`;
  }

  const advanceText = advance > 0 ? ` • ${inr(advance)} advance` : '';

  if (allocs.length === 1) {
    const a = allocs[0];
    if (a.remainingAfter <= 0) {
      return `Full payment for ${label(a)} (${inr(a.amountPaid)})${advanceText}`;
    }
    return `Part payment for ${label(a)}: ${inr(a.amountPaid)} paid, ${inr(a.remainingAfter)} pending${advanceText}`;
  }

  const parts = allocs.map(a =>
    `${label(a)} ${inr(a.amountPaid)}${a.remainingAfter <= 0 ? ' (cleared)' : ` (${inr(a.remainingAfter)} pending)`}`
  );
  return `Payment split: ${parts.join(' • ')}${advanceText}`;
}

/**
 * Recomputes the split for every payment of ONE party (customer or vendor), and what is still
 * owed on each credit/bill. `txnNoById` lets callers supply numbers that are about to be assigned.
 */
export function computeLedger(
  transactions: LedgerTransaction[],
  kind: LedgerKind = CUSTOMER_LEDGER,
  txnNoById: Record<string, string | undefined> = {}
): LedgerResult {
  const sorted = [...transactions].sort(compareLedgerOrder);
  const credits = sorted.filter(t => t.type === kind.creditType);
  const payments = sorted.filter(t => t.type === 'payment');

  const remaining: Record<string, number> = {};
  credits.forEach(c => {
    remaining[c.id] = Number(c.amount) || 0;
  });

  // paid[paymentId][creditId] = amount
  const paid: Record<string, Record<string, number>> = {};
  const left: Record<string, number> = {};
  const targets: Record<string, { id?: string; fromLegacyDescription: boolean }> = {};
  payments.forEach(p => {
    paid[p.id] = {};
    left[p.id] = Number(p.amount) || 0;
    targets[p.id] = detectTarget(p, credits);
  });

  const apply = (pId: string, cId: string, limit = Infinity) => {
    const amt = round2(Math.min(left[pId], remaining[cId] || 0, limit));
    if (amt <= 0) return;
    paid[pId][cId] = round2((paid[pId][cId] || 0) + amt);
    remaining[cId] = round2(remaining[cId] - amt);
    left[pId] = round2(left[pId] - amt);
  };

  const held = credits.filter(isOnHold);
  const heldIds = new Set(held.map(c => c.id));
  const open = credits.filter(c => !isOnHold(c));
  const released = open.filter(c => c.paymentHold);
  // Existing allocations on a held purchase stay in place. A new payment
  // cannot settle it, even if it comes from an older client or a quick entry.
  payments.forEach(p => {
    const target = targets[p.id].id;
    if (target && remaining[target] !== undefined && !heldIds.has(target)) apply(p.id, target);
    for (const c of held) {
      if (left[p.id] <= 0) break;
      apply(p.id, c.id, c.paymentHold?.paidBy[p.id] ?? 0);
    }
  });

  // Existing automatic payments keep skipping a released purchase except
  // for their original share. Any unused advance can then settle it.
  payments.forEach(p => {
    const entered = released.length ? getTransactionTimestamp(p.createdAt ?? p.date) : 0;
    for (const c of open) {
      if (left[p.id] <= 0) break;
      const hold = c.paymentHold;
      if (hold?.releasedAt && entered <= hold.releasedAt) {
        apply(p.id, c.id, (hold.paidBy[p.id] ?? 0) - (paid[p.id][c.id] ?? 0));
      } else {
        apply(p.id, c.id);
      }
    }
    for (const c of released) {
      if (left[p.id] <= 0) break;
      apply(p.id, c.id);
    }
  });

  // Remaining balance of each credit after each payment, walking payments chronologically
  const running: Record<string, number> = {};
  credits.forEach(c => {
    running[c.id] = Number(c.amount) || 0;
  });

  const results: Record<string, PaymentResult> = {};
  payments.forEach(p => {
    const allocs: CreditAllocation[] = [];
    // List settled credits in ledger order
    for (const c of credits) {
      const amt = paid[p.id][c.id];
      if (!amt) continue;
      running[c.id] = round2(running[c.id] - amt);
      const creditTxnNo = txnNoById[c.id] ?? c.txnNo;
      allocs.push({
        creditId: c.id,
        ...(creditTxnNo ? { creditTxnNo } : {}),
        creditAmount: Number(c.amount) || 0,
        amountPaid: amt,
        remainingAfter: Math.max(0, running[c.id]),
        ...(c.invoiceNo ? { invoiceNo: c.invoiceNo } : {}),
      });
    }
    const advance = Math.max(0, round2(left[p.id]));
    const target = targets[p.id];
    const auto =
      p.autoDescription === true ||
      (p.autoDescription === undefined && (looksAutoGenerated(p.description) || target.fromLegacyDescription));
    results[p.id] = {
      appliedToCredits: allocs,
      advanceAmount: advance,
      ...(target.id ? { targetCreditId: target.id } : {}),
      autoDescription: auto,
      description: auto ? describePayment(allocs, advance, Number(p.amount) || 0) : (p.description || ''),
    };
  });

  return {
    payments: results,
    remaining,
    dueNow: round2(open.reduce((sum, c) => sum + remaining[c.id], 0)),
    heldBalance: round2(held.reduce((sum, c) => sum + remaining[c.id], 0)),
    unusedAdvance: round2(payments.reduce((sum, p) => sum + results[p.id].advanceAmount, 0)),
  };
}

/** Customer-ledger shorthand used by the customers screen. */
export function computeCustomerLedger(
  transactions: LedgerTransaction[],
  txnNoById: Record<string, string | undefined> = {}
): Record<string, PaymentResult> {
  return computeLedger(transactions, CUSTOMER_LEDGER, txnNoById).payments;
}

const normalizeAllocs = (allocs: any[] | undefined) =>
  JSON.stringify(
    (Array.isArray(allocs) ? allocs : []).map(a => ({
      creditId: a?.creditId ?? null,
      creditTxnNo: a?.creditTxnNo ?? null,
      creditAmount: Number(a?.creditAmount) || 0,
      amountPaid: Number(a?.amountPaid) || 0,
      remainingAfter: Number(a?.remainingAfter) || 0,
      invoiceNo: a?.invoiceNo ?? null,
    }))
  );

export interface LedgerUpdate {
  id: string;
  data: Record<string, any>;
}

/** Party (customer/vendor) collection for a ledger kind. */
export const partyCollection = (kind: LedgerKind) =>
  kind.partyKey === 'customerId' ? 'customers' : 'vendors';

export interface PartyDoc {
  id: string;
  currentBalance?: number;
  txnCount?: number;
  lastTransactionAt?: any;
}

/**
 * Pre-computed summary stored on each customer/vendor record so lists and the dashboard
 * don't need to download every transaction:
 *   currentBalance    = credits/bills − payments (positive = they owe you / you owe vendor)
 *   txnCount          = number of transactions
 *   lastTransactionAt = date of the most recent transaction (null if none)
 * Returns only the parties whose stored summary differs.
 */
export function planPartySummaries(
  all: LedgerTransaction[],
  parties: PartyDoc[],
  kind: LedgerKind = CUSTOMER_LEDGER
): LedgerUpdate[] {
  const totals: Record<string, { balance: number; count: number; last: number }> = {};
  all.forEach(t => {
    const pid = t[kind.partyKey] as string | undefined;
    if (!pid) return;
    const s = (totals[pid] = totals[pid] || { balance: 0, count: 0, last: 0 });
    const amt = Number(t.amount) || 0;
    if (t.type === kind.creditType) s.balance += amt;
    else if (t.type === 'payment') s.balance -= amt;
    s.count += 1;
    s.last = Math.max(s.last, getTransactionTimestamp(t));
  });

  const updates: LedgerUpdate[] = [];
  parties.forEach(p => {
    const s = totals[p.id] || { balance: 0, count: 0, last: 0 };
    const balance = round2(s.balance);
    const lastMs = s.last || 0;
    const data: Record<string, any> = {};
    if (typeof p.currentBalance !== 'number' || round2(p.currentBalance) !== balance) data.currentBalance = balance;
    if (p.txnCount !== s.count) data.txnCount = s.count;
    const storedLast = p.lastTransactionAt ? toMillis(p.lastTransactionAt) : 0;
    if (storedLast !== lastMs) data.lastTransactionAt = lastMs ? new Date(lastMs) : null;
    if (Object.keys(data).length > 0) updates.push({ id: p.id, data });
  });
  return updates;
}

/**
 * Transactions that still carry bill file data inline (current `billAttachment.data` or the
 * older `invoicePhoto` field) and should be moved to the `attachments` collection.
 */
export function findInlineAttachments(all: LedgerTransaction[]) {
  const result: {
    id: string;
    bill: { type: 'image' | 'pdf'; name: string; mimeType: string; size?: number; data: string };
  }[] = [];
  all.forEach((t: any) => {
    const b = t.billAttachment;
    if (b && typeof b.data === 'string' && b.data.length > 0 && !b.attachmentId) {
      result.push({
        id: t.id,
        bill: {
          type: b.type === 'pdf' ? 'pdf' : 'image',
          name: b.name || (b.type === 'pdf' ? 'Bill_Document.pdf' : 'Bill_Photo.jpg'),
          mimeType: b.mimeType || (b.type === 'pdf' ? 'application/pdf' : 'image/jpeg'),
          ...(typeof b.size === 'number' ? { size: b.size } : {}),
          data: b.data,
        },
      });
    } else if (!b && typeof t.invoicePhoto === 'string' && t.invoicePhoto.length > 0) {
      result.push({
        id: t.id,
        bill: { type: 'image', name: 'Bill_Photo.jpg', mimeType: 'image/jpeg', data: t.invoicePhoto },
      });
    }
  });
  return result;
}

/**
 * Given ALL of a user's transactions of one ledger kind, returns the minimal set of field
 * updates needed to make numbers, splits and descriptions correct.
 */
export function planLedgerSync(all: LedgerTransaction[], kind: LedgerKind = CUSTOMER_LEDGER): LedgerUpdate[] {
  const txns = all.filter(t => t[kind.partyKey]);

  // 1. Assign transaction numbers to any transaction missing one (in ledger order).
  //    Numbers with an older prefix keep their digits under the current prefix (TXN-0007 → CTN-0007).
  let maxSeq = 0;
  const txnNoById: Record<string, string> = {};
  txns.forEach(t => {
    const seq = ledgerSeq(t.txnNo, kind);
    if (seq > 0) {
      txnNoById[t.id] = formatTxnNo(seq, kind.prefix);
      maxSeq = Math.max(maxSeq, seq);
    }
  });
  // Guard against duplicates (e.g. two devices offline) — later duplicates get renumbered
  const seen = new Set<string>();
  const needsNumber: LedgerTransaction[] = [];
  [...txns].sort(compareLedgerOrder).forEach(t => {
    const no = txnNoById[t.id];
    if (!no || seen.has(no)) {
      delete txnNoById[t.id];
      needsNumber.push(t);
    } else {
      seen.add(no);
    }
  });
  needsNumber.forEach(t => {
    maxSeq += 1;
    txnNoById[t.id] = formatTxnNo(maxSeq, kind.prefix);
  });

  const updates: Record<string, Record<string, any>> = {};
  const set = (id: string, key: string, value: any) => {
    updates[id] = updates[id] || {};
    updates[id][key] = value;
  };

  txns.forEach(t => {
    if (t.txnNo !== txnNoById[t.id]) set(t.id, 'txnNo', txnNoById[t.id]);
  });

  // 2. Recompute payment splits + descriptions per party
  const byParty: Record<string, LedgerTransaction[]> = {};
  txns.forEach(t => {
    const key = t[kind.partyKey] as string;
    (byParty[key] = byParty[key] || []).push(t);
  });

  Object.values(byParty).forEach(list => {
    const { payments } = computeLedger(list, kind, txnNoById);
    list.forEach(t => {
      if (t.type !== 'payment') return;
      const r = payments[t.id];
      if (!r) return;
      if (normalizeAllocs(t.appliedToCredits) !== normalizeAllocs(r.appliedToCredits)) {
        set(t.id, 'appliedToCredits', r.appliedToCredits);
      }
      if ((Number(t.advanceAmount) || 0) !== r.advanceAmount) {
        set(t.id, 'advanceAmount', r.advanceAmount);
      }
      if (r.targetCreditId && t.targetCreditId !== r.targetCreditId) {
        set(t.id, 'targetCreditId', r.targetCreditId);
      }
      if (t.autoDescription !== r.autoDescription) {
        set(t.id, 'autoDescription', r.autoDescription);
      }
      if (r.autoDescription && (t.description || '') !== r.description) {
        set(t.id, 'description', r.description);
      }
    });
  });

  return Object.entries(updates).map(([id, data]) => ({ id, data }));
}
