/**
 * Utility functions for handling partial payments, overpayments, and payment tracking
 */

export interface CreditTransaction {
  id: string;
  amount: number;
  description: string;
  date: any;
  invoiceNo?: string;
}

export interface PaymentAllocation {
  creditId: string;
  creditAmount: number;
  amountPaid: number;
  remainingAfter: number;
  invoiceNo?: string;
}

export interface PaymentBreakdown {
  appliedToCredits: PaymentAllocation[];
  overpaymentAmount: number;
  totalApplied: number;
}

/**
 * Calculate how a payment should be allocated across outstanding credits
 * Applies payments to oldest credits first (FIFO)
 */
export function allocatePaymentToCredits(
  paymentAmount: number,
  outstandingCredits: CreditTransaction[]
): PaymentBreakdown {
  const allocations: PaymentAllocation[] = [];
  let remainingPayment = paymentAmount;

  // Sort credits by date (oldest first)
  const sortedCredits = [...outstandingCredits].sort((a, b) => toMillis(a.date) - toMillis(b.date));

  for (const credit of sortedCredits) {
    if (remainingPayment <= 0) break;

    const amountToApply = Math.min(remainingPayment, credit.amount);
    const remaining = credit.amount - amountToApply;

    allocations.push({
      creditId: credit.id,
      creditAmount: credit.amount,
      amountPaid: amountToApply,
      remainingAfter: remaining,
      invoiceNo: credit.invoiceNo,
    });

    remainingPayment -= amountToApply;
  }

  return {
    appliedToCredits: allocations,
    overpaymentAmount: remainingPayment,
    totalApplied: paymentAmount - remainingPayment,
  };
}

const toMillis = (d: any): number =>
  d?.toMillis ? d.toMillis() : d?.getTime ? d.getTime() : 0;

/**
 * Calculates remaining balance for each credit transaction given all transactions (credits and payments).
 *
 * Pass 1: payments that explicitly name the credits they settle (`appliedToCredits`) are applied
 *         to those credits first (capped at what is still owed on each credit).
 * Pass 2: any unallocated payment amount (and payments with no allocation) is applied FIFO,
 *         oldest credit first.
 */
export function getCreditRemainingBalances(transactions: any[]): Record<string, number> {
  const credits = transactions
    .filter(t => t.type === 'credit')
    .sort((a, b) => toMillis(a.date) - toMillis(b.date));

  const payments = transactions
    .filter(t => t.type === 'payment')
    .sort((a, b) => toMillis(a.date) - toMillis(b.date));

  const remainingMap: Record<string, number> = {};
  credits.forEach(c => {
    remainingMap[c.id] = Number(c.amount) || 0;
  });

  // Pass 1: honour explicit allocations
  const leftovers: number[] = payments.map(p => Number(p.amount) || 0);
  payments.forEach((payment, idx) => {
    const allocations: { creditId?: string; amountPaid?: number }[] = Array.isArray(payment.appliedToCredits)
      ? payment.appliedToCredits
      : [];
    for (const alloc of allocations) {
      if (leftovers[idx] <= 0) break;
      if (!alloc?.creditId || remainingMap[alloc.creditId] === undefined) continue;
      const applied = Math.min(
        Number(alloc.amountPaid) || 0,
        remainingMap[alloc.creditId],
        leftovers[idx]
      );
      if (applied > 0) {
        remainingMap[alloc.creditId] -= applied;
        leftovers[idx] -= applied;
      }
    }
  });

  // Pass 2: allocate whatever is left FIFO across credits
  for (let i = 0; i < payments.length; i++) {
    let pAmount = leftovers[i];
    for (const credit of credits) {
      if (pAmount <= 0) break;
      const currentRemaining = remainingMap[credit.id] || 0;
      if (currentRemaining > 0) {
        const applied = Math.min(pAmount, currentRemaining);
        remainingMap[credit.id] = currentRemaining - applied;
        pAmount -= applied;
      }
    }
  }

  return remainingMap;
}

/**
 * Removes undefined fields from allocations so Firestore never receives `undefined` values.
 */
export function sanitizeAllocations(allocations: PaymentAllocation[]): PaymentAllocation[] {
  return allocations.map(a => ({
    creditId: a.creditId,
    creditAmount: a.creditAmount,
    amountPaid: a.amountPaid,
    remainingAfter: a.remainingAfter,
    ...(a.invoiceNo ? { invoiceNo: a.invoiceNo } : {}),
  }));
}

/**
 * Calculate outstanding balance considering all credits and payments
 */
export function calculateOutstandingBalance(
  credits: CreditTransaction[],
  payments: { amount: number }[]
): number {
  const totalCredit = credits.reduce((sum, c) => sum + c.amount, 0);
  const totalPayment = payments.reduce((sum, p) => sum + p.amount, 0);
  return totalCredit - totalPayment;
}

/**
 * Generate description for a payment transaction showing what it paid for
 */
export function generatePaymentDescription(
  breakdown: PaymentBreakdown,
  paymentAmount: number
): string {
  if (breakdown.appliedToCredits.length === 0) {
    return `Advance payment of ₹${paymentAmount.toLocaleString('en-IN')}`;
  }

  if (breakdown.appliedToCredits.length === 1) {
    const allocation = breakdown.appliedToCredits[0];
    const isFullPayment = allocation.remainingAfter === 0;
    const invoiceInfo = allocation.invoiceNo ? ` Invoice ${allocation.invoiceNo}` : '';

    if (isFullPayment) {
      return `Full payment for${invoiceInfo} (₹${allocation.creditAmount.toLocaleString('en-IN')})`;
    } else {
      return `Partial payment for${invoiceInfo} (₹${allocation.amountPaid.toLocaleString('en-IN')} of ₹${allocation.creditAmount.toLocaleString('en-IN')})`;
    }
  }

  // Multiple credits paid
  const lines = [`Payment of ₹${paymentAmount.toLocaleString('en-IN')} applied to ${breakdown.appliedToCredits.length} credit(s):`];
  breakdown.appliedToCredits.forEach(alloc => {
    const invoiceInfo = alloc.invoiceNo ? ` (Invoice ${alloc.invoiceNo})` : '';
    lines.push(`  • ₹${alloc.amountPaid.toLocaleString('en-IN')}${invoiceInfo}`);
  });

  if (breakdown.overpaymentAmount > 0) {
    lines.push(`  • ₹${breakdown.overpaymentAmount.toLocaleString('en-IN')} as advance`);
  }

  return lines.join('\n');
}
