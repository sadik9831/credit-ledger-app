/// <reference types="node" />
// npx tsc --ignoreConfig --target es2022 --module commonjs --skipLibCheck --outDir .expo/ledger-tests tests/ledgerSync.test.ts
// Then run node --test .expo/ledger-tests/tests/ledgerSync.test.js
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  computeLedger, isOnHold, paymentChoices, planLedgerSync, planPartySummaries,
  startPaymentHold, VENDOR_LEDGER, type LedgerTransaction,
} from '../src/utils/ledgerSync';

function entry(n: number, amount: number, type = 'credit'): LedgerTransaction {
  const date = new Date(2026, 11, 28, 10, n);
  return { id: String(n), customerId: 'dummy', txnNo: `CTN-0${120 + n}`, type, amount, date, createdAt: date };
}

const older = entry(1, 500);
const newer = entry(2, 300);
const received = entry(3, 250, 'payment');

test('retarget an existing ₹250 payment from the ₹500 purchase to the ₹300 one', () => {
  const list = [older, newer, received];
  const old = computeLedger(list);
  assert.deepEqual(old.remaining, { 1: 250, 2: 300 });
  assert.deepEqual(paymentChoices(list, old, '3').map(c => c.available), [500, 300]);
  const corrected = [older, newer, {
    ...received, appliedToCredits: old.payments['3'].appliedToCredits, targetCreditId: '2',
  }];
  const result = computeLedger(corrected);
  assert.deepEqual(result.remaining, { 1: 500, 2: 50 });
  assert.match(result.payments['3'].description, /CTN-0122/);
  assert.equal(planPartySummaries(corrected, [{ id: 'dummy' }])[0].data.currentBalance, 550);
  const changes = planLedgerSync(corrected);
  const synced = corrected.map(t => ({ ...t, ...changes.find(c => c.id === t.id)?.data }));
  assert.deepEqual(planLedgerSync(synced), []);
  assert.deepEqual(computeLedger(synced).remaining, result.remaining);
});

test('two partial payments clear a purchase, automatic payments still start with the oldest', () => {
  const list = [older, newer, { ...received, targetCreditId: '2' },
    { ...entry(4, 50, 'payment'), targetCreditId: '2' }, entry(5, 10, 'payment')];
  assert.deepEqual(computeLedger(list).remaining, { 1: 490, 2: 0 });
  assert.deepEqual(paymentChoices(list, computeLedger(list), null).map(c => c.available), [490]);
  assert.deepEqual(computeLedger(list.slice(0, 3)).remaining, { 1: 500, 2: 50 });
});

test('choosing Automatic explicitly overrides legacy payment descriptions', () => {
  const payment = { ...received, description: 'Payment for invoice 42', targetCreditId: null };
  assert.deepEqual(computeLedger([older, { ...newer, invoiceNo: '42' }, payment]).remaining, { 1: 250, 2: 300 });
});

test('a hold keeps past payments, skips new payments and preserves later allocations on release', () => {
  const hold = startPaymentHold('1', computeLedger([older, received]).payments);
  const paused = { ...older, paymentHold: hold };
  const next = entry(4, 200, 'payment');
  const list = [paused, newer, received, next];
  assert.ok(isOnHold(paused));
  const result = computeLedger(list);
  assert.deepEqual(result.remaining, { 1: 250, 2: 100 });
  assert.equal(result.heldBalance, 250);
  assert.equal(result.dueNow, 100);
  assert.equal(result.unusedAdvance, 0);
  assert.deepEqual(paymentChoices(list, result, null).map(c => c.credit.id), ['2']);
  assert.deepEqual(computeLedger([paused, newer, next]).remaining, { 1: 500, 2: 100 });
  const released = { ...older, paymentHold: { ...hold, releasedAt: next.createdAt.getTime() + 1 } };
  assert.ok(!isOnHold(released));
  assert.deepEqual(computeLedger([released, newer, received, next]).remaining, result.remaining);
  const later = computeLedger([released, newer, received, next, entry(5, 75, 'payment')]);
  assert.deepEqual(later.remaining, { 1: 175, 2: 100 });
});

test('a held purchase rejects new targets and leaves excess as an advance until release', () => {
  const paused = { ...older, paymentHold: { paidBy: {} } };
  const payment = { ...entry(3, 350, 'payment'), targetCreditId: '1' };
  const ledger = computeLedger([paused, newer, payment]);
  assert.deepEqual(ledger.remaining, { 1: 500, 2: 0 });
  assert.equal(ledger.payments['3'].advanceAmount, 50);
  assert.equal(ledger.dueNow, 0);
  assert.equal(ledger.heldBalance, 500);
  assert.equal(ledger.unusedAdvance, 50);
  const released = { ...older, paymentHold: { paidBy: {}, releasedAt: payment.createdAt.getTime() + 1 } };
  assert.deepEqual(computeLedger([released, newer, { ...payment, targetCreditId: null }]).remaining, { 1: 450, 2: 0 });
});

test('unrelated vendor allocations are unchanged', () => {
  assert.deepEqual(computeLedger([{ ...older, type: 'debit' }, received], VENDOR_LEDGER).remaining, { 1: 250 });
});
