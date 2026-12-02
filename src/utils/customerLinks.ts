/**
 * Linked customers: a billing name (e.g. "RSR Constructions", with its GSTIN) whose bills go into
 * another customer's account (its owner, "Subba Reddy"), so everything one person owes is in one
 * ledger — the company bills and the things he buys without a bill.
 *
 * Stored on the billing name: customers/{id}.ledgerCustomerId = the account its bills go to.
 * Only one step: a main account is never linked further.
 */
export interface LinkableCustomer {
  id: string;
  name: string;
  ledgerCustomerId?: string | null;
}

/** The customer whose ledger gets this customer's bills and payments (the customer itself when not linked). */
export function ledgerAccountFor<T extends LinkableCustomer>(customers: T[], customer: T): T;
export function ledgerAccountFor<T extends LinkableCustomer>(customers: T[], customer: T | null | undefined): T | null | undefined;
export function ledgerAccountFor<T extends LinkableCustomer>(customers: T[], customer: T | null | undefined) {
  if (!customer?.ledgerCustomerId || customer.ledgerCustomerId === customer.id) return customer;
  return customers.find((c) => c.id === customer.ledgerCustomerId) ?? customer;
}

/** Billing names whose bills go into this customer's account. */
export function billingNamesOf<T extends LinkableCustomer>(customers: T[], accountId: string): T[] {
  return customers.filter((c) => c.ledgerCustomerId === accountId && c.id !== accountId);
}

/** Why `from` can't send its bills to `to` (null = it can). */
export function linkProblem<T extends LinkableCustomer>(customers: T[], from: T, to: T): string | null {
  if (from.id === to.id) return 'A customer cannot be linked to itself.';
  if (to.ledgerCustomerId && to.ledgerCustomerId !== to.id) {
    const main = customers.find((c) => c.id === to.ledgerCustomerId);
    return `${to.name}'s bills already go to ${main ? main.name : 'another customer'}. Choose the main account${main ? ` (${main.name})` : ''} instead.`;
  }
  const others = billingNamesOf(customers, from.id);
  if (others.length) {
    return `Bills of ${others.map((c) => c.name).join(', ')} go to ${from.name}, so ${from.name} has to stay a main account.`;
  }
  return null;
}

/** Ledger text for an invoice: "Invoice INV/2026-27/012 · RSR Constructions (Seal kit, Hose)". */
export function describeInvoiceEntry(invoiceNo: string, itemNames: string[], billedToName?: string): string {
  const names = itemNames.map((n) => n.trim()).filter(Boolean);
  return `Invoice ${invoiceNo.trim()}${billedToName ? ` · ${billedToName.trim()}` : ''}${names.length ? ` (${names.join(', ')})` : ''}`;
}
