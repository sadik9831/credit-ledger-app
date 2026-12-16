/**
 * GST Invoice website ↔ Firebase.
 *
 * Uses the SAME Firebase project, login and database as the Credit Ledger app, so:
 *  - the customer list is the app's customer list (plus address lines and GSTIN),
 *  - every saved invoice is also a credit entry in that customer's ledger (the app gives it a
 *    CTN number), with the invoice PDF attached as the bill,
 *  - "Paid now" also records the payment, so the customer's balance does not go up.
 *
 * Collections (all records carry `userId`; firestore.rules only lets the owner read/write them):
 *   invoices      — the full GST invoice (items, CGST/SGST/IGST, address, GSTIN, …)
 *   transactions  — ledger entries (credit for the invoice, payment for "Paid now")
 *   attachments   — the invoice PDF (data URL), referenced from the credit entry
 *   customers     — shared with the app
 *
 * Exposes window.InvoiceDB and fires `invoicedb-auth` ({ detail: { user } }) on login/logout.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.3.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  connectAuthEmulator,
} from 'https://www.gstatic.com/firebasejs/13.3.0/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch,
  increment,
  deleteDoc,
} from 'https://www.gstatic.com/firebasejs/13.3.0/firebase-firestore.js';

// ---------------------------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------------------------

// Same web config as the app (src/firebaseConfig.web.js). Public identifiers; the data is
// protected by firestore.rules.
const firebaseConfig = {
  apiKey: 'AIzaSyCZS54vxyZWMh8Qu5OVuKABckhofOv5teE',
  authDomain: 'omni-project-1.firebaseapp.com',
  projectId: 'omni-project-1',
  storageBucket: 'omni-project-1.firebasestorage.app',
  messagingSenderId: '273473449991',
  appId: '1:273473449991:web:ec6d6cd53d113f2ec17aa2',
};

// Local testing only: http://localhost:5000/?emulator=1 talks to the Firebase emulators
// (a throw-away test database), never to the real data.
const useEmulator =
  ['localhost', '127.0.0.1'].includes(location.hostname) &&
  new URLSearchParams(location.search).has('emulator');

const app = initializeApp(
  useEmulator ? { apiKey: 'demo-key', projectId: 'demo-invoice', appId: 'demo-app' } : firebaseConfig
);
const auth = getAuth(app);

let db;
try {
  db = initializeFirestore(app, {
    localCache: useEmulator
      ? memoryLocalCache()
      : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    ignoreUndefinedProperties: true,
  });
} catch (error) {
  console.warn('Offline cache unavailable, using memory cache', error);
  db = initializeFirestore(app, { localCache: memoryLocalCache(), ignoreUndefinedProperties: true });
}

if (useEmulator) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const MAX_PDF_DATA_URL = 950000; // Firestore documents are limited to 1 MiB
const SAVE_TIMEOUT_MS = 30000;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

function uid() {
  const user = auth.currentUser;
  if (!user) throw new Error('You are logged out. Please log in again.');
  return user.uid;
}

/** Indian financial year of a YYYY-MM-DD date, e.g. "2026-27" (FY starts 1 April). */
export function financialYear(iso) {
  const [y, m] = String(iso).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/** "INV/2026-27/019" → { fy: "2026-27", seq: 19 }; anything else → null. */
export function parseInvoiceNo(invoiceNo) {
  const match = /^(?:E-)?INV\s*\/\s*(\d{4}-\d{2})\s*\/\s*0*(\d+)$/i.exec(String(invoiceNo || '').trim());
  return match ? { fy: match[1], seq: parseInt(match[2], 10) } : null;
}

/** YYYY-MM-DD → Date on that day at the current time (same-day entries keep their order). */
function dateFromISO(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const now = new Date();
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
}

const isoToDMY = (iso) => {
  const [y, m, d] = String(iso).split('-');
  return `${d}/${m}/${y}`;
};

const toMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return 0;
};

/** Waits for the server to confirm a write; a slow connection gets a clear message. */
function confirmed(writePromise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        'Saving is taking too long. Check the internet connection. Do NOT save again: ' +
          'the invoice is kept on this device and finishes saving by itself when the connection is back.'
      );
      error.code = 'save-timeout';
      reject(error);
    }, SAVE_TIMEOUT_MS);
  });
  return Promise.race([writePromise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Reads one of this user's records; null when it does not exist. (The security rules refuse to
 * read a record that is not there, so "permission denied" here means it was deleted.)
 */
async function getOwnDoc(ref) {
  try {
    const snap = await getDoc(ref);
    return snap.exists() ? snap : null;
  } catch (error) {
    if (error && error.code === 'permission-denied') return null;
    throw error;
  }
}

/** Ids of an entry's stored files: billAttachment, plus moreAttachments added in the app */
function entryAttachmentIds(entry) {
  if (!entry) return [];
  const more = Array.isArray(entry.moreAttachments) ? entry.moreAttachments : [];
  return [entry.billAttachment, ...more].map((file) => file && file.attachmentId).filter(Boolean);
}

/** Deletes a stored PDF in the background; never blocks or throws (the app does the same). */
function deleteAttachmentLater(attachmentId) {
  if (!attachmentId) return;
  deleteDoc(doc(db, 'attachments', attachmentId)).catch((error) =>
    console.warn('Could not delete old invoice PDF', attachmentId, error)
  );
}

function customerFromDoc(snap) {
  const data = snap.data();
  return {
    id: snap.id,
    name: String(data.name || '').trim(),
    phone: data.phone || '',
    place: data.place || '',
    address1: data.address1 || '',
    address2: data.address2 || '',
    address3: data.address3 || '',
    gstin: data.gstin || '',
    lastTransactionAt: toMillis(data.lastTransactionAt),
    // Marked when used on this website (or imported from the old website)
    invoiceCustomer: data.invoiceCustomer === true || data.source === 'invoice-import',
    // Prices for this customer include GST (else + GST): remembered from their last bill
    pricesIncludeGst: data.pricesIncludeGst === true,
    // Linked billing name: its bills go into this customer's account (set in the app)
    ledgerCustomerId: typeof data.ledgerCustomerId === 'string' && data.ledgerCustomerId !== snap.id ? data.ledgerCustomerId : '',
  };
}

/** The invoice's ledger entries: the credit, its "Paid now" payment, and other payments the app linked to it. */
async function findLedgerEntries(invoiceId) {
  const userId = uid();
  const linked = await getDocs(
    query(collection(db, 'transactions'), where('userId', '==', userId), where('invoiceId', '==', invoiceId))
  );
  let credit = null;
  let payment = null;
  linked.forEach((snap) => {
    const entry = { id: snap.id, ...snap.data() };
    if (entry.type === 'credit' && !credit) credit = entry;
    else if (entry.type === 'payment' && !payment) payment = entry;
  });

  let otherPayments = 0;
  if (credit) {
    const targeted = await getDocs(
      query(collection(db, 'transactions'), where('userId', '==', userId), where('targetCreditId', '==', credit.id))
    );
    targeted.forEach((snap) => {
      if (!payment || snap.id !== payment.id) otherPayments += 1;
    });
  }
  return { credit, payment, otherPayments };
}

/** "Invoice INV/2026-27/012 · RSR Constructions (Seal kit, Hose)" — the name only when billed to a linked name. */
function describeInvoice(invoiceNo, items, billedToName = '') {
  const names = items.map((item) => String(item.name || '').trim()).filter(Boolean);
  return `Invoice ${invoiceNo}${billedToName ? ` · ${billedToName}` : ''}${names.length ? ` (${names.join(', ')})` : ''}`;
}

// ---------------------------------------------------------------------------------------------
// Stock (shared with the app's Stock screen)
// ---------------------------------------------------------------------------------------------

/** The user's stock items, for the item boxes (name, unit, what is left, selling price). */
async function listStockItems() {
  const snap = await getDocs(query(collection(db, 'stock_items'), where('userId', '==', uid())));
  return snap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || '').trim(),
        unit: data.unit || 'pcs',
        stock: Number(data.stock) || 0,
        sellPrice: Number(data.sellPrice) || 0,
        priceIncludesGst: !!data.priceIncludesGst,
        // Pack (1 Can = 26 L); sellInPack: billed by the pack, sellPrice is per pack
        packName: String(data.buyUnit || '').trim(),
        packQty: Number(data.buyUnitQty) || 0,
        sellInPack: data.sellUnit === 'pack',
        brand: data.brand || '',
        size: data.size || '',
        partNo: data.partNo || '',
        gstRate: Number.isFinite(Number(data.gstRate)) ? Number(data.gstRate) : 18,
        isService: !!data.isService,
        // Hose assembly: hoses are in the Hose group; the price is shared out by card price (or cost)
        group: String(data.group || '').trim(),
        cost: typeof data.avgCost === 'number' && data.avgCost > 0 ? data.avgCost : Number(data.buyPrice) || 0,
      };
    })
    .filter((i) => i.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
}

/** Stock lines an invoice made earlier (replaced when it is edited, removed when it is deleted). */
async function stockLinesForInvoice(invoiceId) {
  const snap = await getDocs(
    query(collection(db, 'stock_moves'), where('userId', '==', uid()), where('refId', '==', invoiceId))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** A hose assembly as saved on a line: what one assembly takes out of stock (unknown parts dropped). */
function cleanAssembly(raw) {
  if (!raw || !Array.isArray(raw.parts)) return null;
  const parts = raw.parts
    .filter((p) => p && p.itemId && Number(p.qty) > 0)
    .map((p) => ({
      itemId: String(p.itemId),
      name: String(p.name || ''),
      qty: round3(Number(p.qty)),
      role: p.role === 'hose' || p.role === 'ferrule' ? p.role : 'fitting',
    }));
  if (!parts.length) return null;
  // The length as typed when not in feet (18 in, 1.5 m); lengthFt always
  const unit = raw.unit === 'in' || raw.unit === 'm' ? raw.unit : null;
  return {
    lengthFt: round2(Number(raw.lengthFt) || 0),
    ...(unit && Number(raw.length) > 0 ? { length: round2(Number(raw.length)), unit } : {}),
    parts,
    ...(Number(raw.charge) > 0 ? { charge: round2(Number(raw.charge)) } : {}),
  };
}

/**
 * The stock lines of `count` hose assemblies at `rate` each (before GST): every part goes out,
 * and the rate is shared out over the parts by their card prices (by cost when no card has a
 * price, else evenly), as the app does, so its profit report sees the whole sale.
 */
function assemblyStockLines(assembly, count, rate, stockById) {
  const parts = (assembly ? assembly.parts : [])
    .map((part) => ({ part, item: stockById.get(part.itemId) }))
    .filter((x) => x.item && !x.item.isService && Number(x.part.qty) > 0);
  if (!parts.length || !(count > 0)) return [];
  const packQty = (item) => (item.sellUnit === 'pack' && String(item.buyUnit || '').trim() && Number(item.buyUnitQty) > 0 ? Number(item.buyUnitQty) : 1);
  const cost = (item) => (typeof item.avgCost === 'number' && item.avgCost > 0 ? item.avgCost : Number(item.buyPrice) || 0);
  const byCard = parts.map(({ part, item }) => part.qty * ((Number(item.sellPrice) || 0) / packQty(item)));
  const byCost = parts.map(({ part, item }) => part.qty * cost(item));
  const weights = byCard.some((w) => w > 0) ? byCard : byCost.some((w) => w > 0) ? byCost : parts.map(() => 1);
  const total = weights.reduce((sum, w) => sum + w, 0);
  return parts.map(({ part }, i) => ({
    itemId: part.itemId,
    qty: -round3(part.qty * count),
    unitPrice: rate > 0 ? (rate * weights[i]) / total / part.qty : 0,
  }));
}

/**
 * Puts an invoice's stock lines into its batch: old lines out, new ones (items picked from stock
 * go out of stock, a hose assembly's parts too) in, each item's stock changed by the difference.
 * Deleted items and services are skipped, so the invoice still saves. The app's stock sync
 * confirms the figures.
 */
async function stageInvoiceStock(batch, invoiceId, label, date, items, oldMoves, discountShare = 1) {
  const userId = uid();
  const wanted = items.filter((item) => (item.itemId || item.assembly) && round3(item.qty) > 0);
  if (!wanted.length && !oldMoves.length) return;
  const stockSnap = await getDocs(query(collection(db, 'stock_items'), where('userId', '==', userId)));
  const stockById = new Map(stockSnap.docs.map((d) => [d.id, d.data()]));
  const now = new Date();
  const change = new Map();
  oldMoves.forEach((m) => {
    batch.delete(doc(db, 'stock_moves', m.id));
    change.set(m.itemId, round3((change.get(m.itemId) || 0) - (Number(m.qty) || 0)));
  });
  wanted.forEach((item) => {
    if (item.assembly) {
      assemblyStockLines(cleanAssembly(item.assembly), Number(item.qty) || 0, Number(item.rate) || 0, stockById).forEach((line) => {
        batch.set(doc(collection(db, 'stock_moves')), {
          userId,
          itemId: line.itemId,
          type: 'sale',
          qty: line.qty,
          ...(line.unitPrice > 0 ? { unitPrice: round2(line.unitPrice), netPrice: round2(line.unitPrice * discountShare) } : {}),
          note: 'Hose assembly',
          refCollection: 'invoices',
          refId: invoiceId,
          refLabel: label,
          date,
          createdAt: now,
        });
        change.set(line.itemId, round3((change.get(line.itemId) || 0) + line.qty));
      });
      return;
    }
    const stockItem = stockById.get(item.itemId);
    if (!stockItem || stockItem.isService) return;
    // A pack (1 Can) takes its quantity out of stock (26 L)
    const perUnit = Number(item.perUnit) > 0 ? Number(item.perUnit) : 1;
    const qty = -round3(item.qty * perUnit);
    batch.set(doc(collection(db, 'stock_moves')), {
      userId,
      itemId: item.itemId,
      type: 'sale',
      qty,
      unitPrice: round2(item.rate / perUnit),
      // Before GST and after the invoice's discount: the app's profit report uses it
      netPrice: round2((item.rate / perUnit) * discountShare),
      refCollection: 'invoices',
      refId: invoiceId,
      refLabel: label,
      date,
      createdAt: now,
    });
    change.set(item.itemId, round3((change.get(item.itemId) || 0) + qty));
  });
  change.forEach((delta, itemId) => {
    if (delta !== 0 && stockById.has(itemId)) {
      batch.update(doc(db, 'stock_items', itemId), { stock: increment(delta), updatedAt: now });
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------

/**
 * All the app's customers. `forInvoices` marks the GST invoice customers shown in this website's
 * list: imported from the old website, added or billed here, or with a saved GSTIN/address.
 * (Most ledger customers have no GSTIN, so they are left out of the list — not deleted.)
 */
async function listCustomers() {
  const userId = uid();
  const [snap, invoiceSnap] = await Promise.all([
    getDocs(query(collection(db, 'customers'), where('userId', '==', userId))),
    getDocs(query(collection(db, 'invoices'), where('userId', '==', userId))),
  ]);
  const billed = new Set(invoiceSnap.docs.map((d) => d.data().customerId).filter(Boolean));
  return snap.docs
    .map(customerFromDoc)
    .filter((c) => c.name)
    .map((c) => ({
      ...c,
      forInvoices: c.invoiceCustomer || billed.has(c.id) || !!(c.gstin || c.address1 || c.address2 || c.address3),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/** Creates a customer (when no id) or updates its address lines and GSTIN. Returns the id. */
async function saveCustomer({ id, name, address1 = '', address2 = '', address3 = '', gstin = '' }) {
  const userId = uid();
  const details = {
    address1: address1.trim(),
    address2: address2.trim(),
    address3: address3.trim(),
    gstin: gstin.trim().toUpperCase(),
  };
  const batch = writeBatch(db);
  let ref;
  if (id) {
    ref = doc(db, 'customers', id);
    batch.update(ref, { ...details, invoiceCustomer: true, updatedAt: new Date() });
  } else {
    ref = doc(collection(db, 'customers'));
    batch.set(ref, newCustomerData(userId, name, details));
  }
  await confirmed(batch.commit());
  return ref.id;
}

function newCustomerData(userId, name, details) {
  return {
    userId,
    name: String(name).trim().replace(/\s+/g, ' '),
    phone: '',
    place: '',
    isFavorite: false,
    currentBalance: 0,
    txnCount: 0,
    createdAt: new Date(),
    invoiceCustomer: true, // shown in the invoice website's customer list
    ...details,
  };
}

// ---------------------------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------------------------

/** Next number in the INV/<financial year>/NNN series for the given invoice date. */
async function getNextInvoiceNo(iso) {
  const fy = financialYear(iso);
  const snap = await getDocs(
    query(collection(db, 'invoices'), where('userId', '==', uid()), where('fy', '==', fy))
  );
  let max = 0;
  snap.forEach((d) => {
    const seq = Number(d.data().seq) || 0;
    if (seq > max) max = seq;
  });
  return `INV/${fy}/${String(max + 1).padStart(3, '0')}`;
}

/** Id of another invoice already using this number, or null. */
async function findInvoiceIdByNo(invoiceNo, exceptId = null) {
  const snap = await getDocs(
    query(collection(db, 'invoices'), where('userId', '==', uid()), where('invoiceNo', '==', invoiceNo.trim()))
  );
  const other = snap.docs.find((d) => d.id !== exceptId);
  return other ? other.id : null;
}

async function listInvoices() {
  const snap = await getDocs(query(collection(db, 'invoices'), where('userId', '==', uid())));
  return snap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        invoiceNo: data.invoiceNo || '',
        invoiceDate: data.invoiceDate || '',
        customerName: data.customerName || '',
        totalAfterTax: Number(data.totalAfterTax) || 0,
        seq: Number(data.seq) || 0,
        createdAt: toMillis(data.createdAt),
      };
    })
    .sort(
      (a, b) =>
        b.invoiceDate.localeCompare(a.invoiceDate) || b.seq - a.seq || b.createdAt - a.createdAt
    );
}

async function getInvoice(invoiceId) {
  const snap = await getOwnDoc(doc(db, 'invoices', invoiceId));
  if (!snap) throw new Error('This invoice no longer exists.');
  return { id: snap.id, ...snap.data() };
}

/** What deleting/editing this invoice will touch in the app's ledger. */
async function ledgerStatus(invoiceId) {
  const invoice = await getInvoice(invoiceId);
  const { credit, payment, otherPayments } = await findLedgerEntries(invoiceId);
  // A linked billing name's invoice sits in the main account's ledger: name that account
  let customerName = invoice.customerName || '';
  if (credit && credit.customerId && credit.customerId !== invoice.customerId) {
    const account = await getOwnDoc(doc(db, 'customers', credit.customerId));
    if (account) customerName = customerFromDoc(account).name || customerName;
  }
  return {
    inLedger: !!invoice.transactionId,
    creditExists: !!credit,
    creditAmount: credit ? Number(credit.amount) || 0 : 0,
    paymentExists: !!payment,
    otherPayments,
    customerName,
  };
}

/**
 * Saves a new or edited invoice together with its ledger entries, in one atomic write.
 *
 * invoice: {
 *   invoiceNo, invoiceDate (YYYY-MM-DD),
 *   customer: { id|null, name, address1, address2, address3, gstin },
 *   items: [{ name, gstRate, qty, rate, amount, cgst, sgst, igst, total }],
 *   amountBeforeTax, discountType, discountValue, discountAmount, amountAfterDiscount,
 *   cgst, sgst, igst, totalTax, totalAfterTax, amountInWords, isInterState
 * }
 * options: { editingId, paidNow, pdf: { dataUrl, name } }
 */
async function saveInvoice(invoice, { editingId = null, paidNow = false, pdf = null } = {}) {
  const userId = uid();
  const now = new Date();
  const batch = writeBatch(db);

  const old = editingId ? await getInvoice(editingId) : null;
  const invRef = editingId ? doc(db, 'invoices', editingId) : doc(collection(db, 'invoices'));
  const invoiceNo = String(invoice.invoiceNo).trim();
  const total = round2(invoice.totalAfterTax);
  const txDate = dateFromISO(invoice.invoiceDate);
  const parsedNo = parseInvoiceNo(invoiceNo);
  // Invoices imported from the old website were never in the ledger; editing them keeps it that way
  const inLedger = !old || !!old.transactionId;

  const customerDetails = {
    address1: (invoice.customer.address1 || '').trim(),
    address2: (invoice.customer.address2 || '').trim(),
    address3: (invoice.customer.address3 || '').trim(),
    gstin: (invoice.customer.gstin || '').trim().toUpperCase(),
  };

  // ---- Customer (existing, or created now) ----
  let customerId = old ? old.customerId || null : invoice.customer.id || null;
  let customerRef = null;
  let customerIsNew = false;
  let existingCustomer = null;
  if (inLedger) {
    if (customerId) {
      customerRef = doc(db, 'customers', customerId);
      const snap = await getOwnDoc(customerRef);
      if (!snap) throw new Error('This customer was deleted in the app. Tap "Refresh List" and choose the customer again.');
      existingCustomer = customerFromDoc(snap);
    } else {
      customerRef = doc(collection(db, 'customers'));
      customerId = customerRef.id;
      customerIsNew = true;
    }
  }

  // ---- Whose account (ledger) the bill goes to ----
  // A linked billing name (e.g. "RSR Constructions") sends its bills to the main account (its
  // owner). An edited invoice stays in the ledger it is already in.
  const linked = inLedger && old ? await findLedgerEntries(editingId) : { credit: null, payment: null };
  let ledgerId = customerId;
  let ledgerRef = customerRef;
  let ledgerCustomer = existingCustomer;
  if (inLedger) {
    const accountId = linked.credit
      ? linked.credit.customerId
      : linked.payment
        ? linked.payment.customerId
        : existingCustomer && existingCustomer.ledgerCustomerId;
    if (accountId && accountId !== customerId) {
      const accountSnap = await getOwnDoc(doc(db, 'customers', accountId));
      // A main account deleted in the app: the bill stays with the billed customer
      if (accountSnap) {
        ledgerId = accountId;
        ledgerRef = doc(db, 'customers', accountId);
        ledgerCustomer = customerFromDoc(accountSnap);
      }
    }
  }
  const billedElsewhere = inLedger && ledgerId !== customerId;
  const billedToName = String(invoice.customer.name || '').trim();

  // ---- Ledger entries ----
  let creditId = null;
  let paymentId = null;
  let attachmentId = null;
  let replacedAttachmentId = null;
  let balanceChange = 0;
  let countChange = 0;

  if (inLedger) {
    const creditRef = linked.credit ? doc(db, 'transactions', linked.credit.id) : doc(collection(db, 'transactions'));
    creditId = creditRef.id;

    const credit = {
      type: 'credit',
      amount: total,
      description: describeInvoice(invoiceNo, invoice.items, billedElsewhere ? billedToName : ''),
      // Billed to a linked name, booked in the main account: the app shows the billed name
      billedToCustomerId: billedElsewhere ? customerId : null,
      billedToName: billedElsewhere ? billedToName : null,
      invoiceNo,
      invoiceId: invRef.id,
      invoiceDate: isoToDMY(invoice.invoiceDate),
      // Same item format as the app's own invoices: shown in the transaction details
      items: invoice.items.map((item) => ({
        name: String(item.name).trim(),
        quantity: Number(item.qty) || 0,
        price: round2(item.rate),
        total: round2(item.amount),
        ...(item.itemId ? { itemId: String(item.itemId) } : {}),
        ...(item.unitLabel && Number(item.perUnit) > 0 ? { unitLabel: String(item.unitLabel), perUnit: Number(item.perUnit) } : {}),
        ...(cleanAssembly(item.assembly) ? { assembly: cleanAssembly(item.assembly) } : {}),
      })),
      subtotal: round2(invoice.amountBeforeTax),
      tax: round2(invoice.totalTax),
      taxPercent: Number(invoice.items[0]?.gstRate) || 18,
      discount: round2(invoice.discountAmount),
      grandTotal: total,
      customerName: invoice.customer.name,
      date: txDate,
      source: 'invoice-web',
    };

    // Invoice PDF → attached as the bill (opens/shares from the transaction in the app)
    replacedAttachmentId = linked.credit?.billAttachment?.attachmentId || null;
    if (pdf && pdf.dataUrl && pdf.dataUrl.length <= MAX_PDF_DATA_URL) {
      const attRef = doc(collection(db, 'attachments'));
      attachmentId = attRef.id;
      const size = Math.round(((pdf.dataUrl.length - pdf.dataUrl.indexOf(',') - 1) * 3) / 4);
      batch.set(attRef, {
        userId,
        type: 'pdf',
        name: pdf.name,
        mimeType: 'application/pdf',
        size,
        data: pdf.dataUrl,
        parentCollection: 'transactions',
        parentId: creditId,
        createdAt: now,
      });
      credit.billAttachment = { type: 'pdf', name: pdf.name, mimeType: 'application/pdf', size, attachmentId };
    } else {
      credit.billAttachment = null; // too large to store: the ledger entry is saved without the PDF
    }

    if (linked.credit) batch.update(creditRef, { ...credit, updatedAt: now });
    else batch.set(creditRef, { ...credit, customerId: ledgerId, userId, createdAt: now });

    // "Paid now": a payment for the full invoice amount, settling this invoice
    const oldPaymentAmount = linked.payment ? Number(linked.payment.amount) || 0 : 0;
    if (paidNow) {
      const paymentRef = linked.payment
        ? doc(db, 'transactions', linked.payment.id)
        : doc(collection(db, 'transactions'));
      paymentId = paymentRef.id;
      const payment = {
        type: 'payment',
        amount: total,
        description: `Payment for invoice ${invoiceNo}`,
        autoDescription: true, // the app rewrites it with the CTN number
        invoiceNo,
        invoiceId: invRef.id,
        date: txDate,
        targetCreditId: creditId,
        appliedToCredits: [
          { creditId, creditAmount: total, amountPaid: total, remainingAfter: 0, invoiceNo },
        ],
        advanceAmount: 0,
        source: 'invoice-web',
      };
      if (linked.payment) batch.update(paymentRef, { ...payment, updatedAt: now });
      // createdAt 1 ms later keeps the payment listed after its invoice
      else batch.set(paymentRef, { ...payment, customerId: ledgerId, userId, createdAt: new Date(now.getTime() + 1) });
    } else if (linked.payment) {
      batch.delete(doc(db, 'transactions', linked.payment.id));
    }

    // Customer directory balance: updated now; the app recalculates it exactly when it syncs
    const oldEffect = (linked.credit ? Number(linked.credit.amount) || 0 : 0) - oldPaymentAmount;
    balanceChange = round2(total - (paidNow ? total : 0) - oldEffect);
    countChange =
      (linked.credit ? 0 : 1) + (paidNow ? (linked.payment ? 0 : 1) : linked.payment ? -1 : 0);

    if (customerIsNew) {
      batch.set(customerRef, {
        ...newCustomerData(userId, invoice.customer.name, customerDetails),
        ...(typeof invoice.customer.pricesIncludeGst === 'boolean' ? { pricesIncludeGst: invoice.customer.pricesIncludeGst } : {}),
        currentBalance: balanceChange,
        txnCount: countChange,
        lastTransactionAt: txDate,
      });
    } else {
      const update = {
        invoiceCustomer: true, // billed here: keep them in the invoice customer list
      };
      // Fill in address/GSTIN the customer record is missing (never overwrites saved details)
      for (const [key, value] of Object.entries(customerDetails)) {
        if (value && !existingCustomer[key]) update[key] = value;
      }
      // Remembered for the next bill: this customer's prices include GST, or GST is added on top
      if (typeof invoice.customer.pricesIncludeGst === 'boolean' && invoice.customer.pricesIncludeGst !== existingCustomer.pricesIncludeGst) {
        update.pricesIncludeGst = invoice.customer.pricesIncludeGst;
      }
      // Balance of the account the entries are in (the main account for a linked billing name)
      const balanceUpdate = {
        currentBalance: increment(balanceChange),
        txnCount: increment(countChange),
      };
      if (txDate.getTime() > (ledgerCustomer.lastTransactionAt || 0)) balanceUpdate.lastTransactionAt = txDate;
      if (billedElsewhere) {
        batch.update(customerRef, update);
        batch.update(ledgerRef, balanceUpdate);
      } else {
        batch.update(customerRef, { ...update, ...balanceUpdate });
      }
    }
  }

  // ---- The invoice itself ----
  const invoiceData = {
    userId,
    invoiceNo,
    fy: parsedNo ? parsedNo.fy : financialYear(invoice.invoiceDate),
    seq: parsedNo ? parsedNo.seq : 0,
    invoiceDate: invoice.invoiceDate,
    customerId: customerId || null,
    customerName: invoice.customer.name,
    customerGstin: customerDetails.gstin,
    customerAddress1: customerDetails.address1,
    customerAddress2: customerDetails.address2,
    customerAddress3: customerDetails.address3,
    items: invoice.items.map((item, index) => ({
      sNo: index + 1,
      name: String(item.name).trim(),
      gstRate: Number(item.gstRate) || 18,
      qty: Number(item.qty) || 0,
      rate: round2(item.rate),
      amount: round2(item.amount),
      cgst: round2(item.cgst),
      sgst: round2(item.sgst),
      igst: round2(item.igst),
      total: round2(item.total),
      basis: item.basis === 'amount' || item.basis === 'total' ? item.basis : 'rate', // box the price was typed in
      ...(Number(item.rateExact) > 0 ? { rateExact: Number(item.rateExact) } : {}),
      // Picked from stock: this invoice took it out of stock
      ...(item.itemId ? { itemId: String(item.itemId) } : {}),
      // Billed by the pack: "1 Can" (26 L each)
      ...(item.unitLabel && Number(item.perUnit) > 0 ? { unitLabel: String(item.unitLabel), perUnit: Number(item.perUnit) } : {}),
      // A hose assembly: its hose, fittings and ferrules went out of stock
      ...(cleanAssembly(item.assembly) ? { assembly: cleanAssembly(item.assembly) } : {}),
    })),
    amountBeforeTax: round2(invoice.amountBeforeTax),
    discountType: invoice.discountType === 'percent' ? 'percent' : 'fixed',
    discountValue: Number(invoice.discountValue) || 0,
    discountAmount: round2(invoice.discountAmount),
    amountAfterDiscount: round2(invoice.amountAfterDiscount),
    cgst: round2(invoice.cgst),
    sgst: round2(invoice.sgst),
    igst: round2(invoice.igst),
    totalTax: round2(invoice.totalTax),
    totalAfterTax: total,
    amountInWords: invoice.amountInWords || '',
    isInterState: !!invoice.isInterState,
    paidNow: inLedger ? !!paidNow : false,
    transactionId: creditId,
    paymentTransactionId: paymentId,
    attachmentId,
    updatedAt: now,
  };
  if (old) batch.update(invRef, invoiceData);
  else batch.set(invRef, { ...invoiceData, source: 'web', createdAt: now });

  // ---- Stock: items picked from stock go out with the invoice ----
  if (inLedger) {
    const oldMoves = old ? await stockLinesForInvoice(invRef.id) : [];
    await stageInvoiceStock(
      batch,
      invRef.id,
      `Invoice ${invoiceNo} · ${String(invoice.customer.name || '').trim()}`,
      txDate,
      invoice.items,
      oldMoves,
      // Share left after the discount (0.9 for 10% off)
      Number(invoice.amountBeforeTax) > 0 ? Math.max(0, Number(invoice.amountAfterDiscount) || 0) / Number(invoice.amountBeforeTax) : 1
    );
  }

  await confirmed(batch.commit());
  if (replacedAttachmentId && replacedAttachmentId !== attachmentId) deleteAttachmentLater(replacedAttachmentId);

  return {
    invoiceId: invRef.id,
    customerId,
    customerIsNew,
    inLedger,
    pdfStored: !!attachmentId,
    // Whose ledger the bill is in (the main account for a linked billing name)
    ledgerCustomerName: billedElsewhere && ledgerCustomer ? ledgerCustomer.name : '',
  };
}

/** Deletes an invoice together with its ledger entries (credit + "Paid now" payment). */
async function deleteInvoice(invoiceId) {
  const userId = uid();
  const invoice = await getInvoice(invoiceId);
  const { credit, payment } = await findLedgerEntries(invoiceId);
  const batch = writeBatch(db);

  batch.delete(doc(db, 'invoices', invoiceId));
  if (credit) batch.delete(doc(db, 'transactions', credit.id));
  if (payment) batch.delete(doc(db, 'transactions', payment.id));
  // Items this invoice took out of stock come back
  const oldMoves = await stockLinesForInvoice(invoiceId);
  if (oldMoves.length) await stageInvoiceStock(batch, invoiceId, '', new Date(), [], oldMoves);

  // The entries' own customer: a linked billing name's bills are in the main account
  const ledgerCustomerId = (credit && credit.customerId) || (payment && payment.customerId) || invoice.customerId;
  if ((credit || payment) && ledgerCustomerId) {
    const customerRef = doc(db, 'customers', ledgerCustomerId);
    const customerSnap = await getOwnDoc(customerRef);
    if (customerSnap && customerSnap.data().userId === userId) {
      const effect = (credit ? Number(credit.amount) || 0 : 0) - (payment ? Number(payment.amount) || 0 : 0);
      batch.update(customerRef, {
        currentBalance: increment(round2(-effect)),
        txnCount: increment(-((credit ? 1 : 0) + (payment ? 1 : 0))),
      });
    }
  }

  // Kept in the app's Recycle Bin for 30 days (restored from the app, see src/utils/recycleBin.ts):
  // a copy of every deleted record, in the same batch as the delete. The PDF and proof files stay
  // until the bin entry is deleted for good.
  const binRef = doc(collection(db, 'recycle_bin'));
  const kept = [
    ['invoices', invoice],
    ...(credit ? [['transactions', credit]] : []),
    ...(payment ? [['transactions', payment]] : []),
    ...oldMoves.map((m) => ['stock_moves', m]),
  ];
  kept.forEach(([collectionName, { id, ...data }], order) => {
    batch.set(doc(collection(db, 'recycle_bin_items')), { userId, binId: binRef.id, collection: collectionName, docId: id, order, data });
  });
  const needsCustomerId = (credit || payment) ? ledgerCustomerId : invoice.customerId;
  const attachmentIds = [...entryAttachmentIds(credit), ...entryAttachmentIds(payment)];
  batch.set(binRef, {
    userId,
    kind: 'invoice',
    title: `GST invoice ${invoice.invoiceNo}`,
    detail: [
      invoice.customerName,
      `₹${round2(invoice.totalAfterTax).toLocaleString('en-IN')}`,
      String(invoice.invoiceDate || '').split('-').reverse().join('/'),
    ]
      .filter(Boolean)
      .join(' · '),
    ...(needsCustomerId ? { needs: { collection: 'customers', id: needsCustomerId, label: invoice.customerName || 'The customer' } } : {}),
    ...(invoice.invoiceNo ? { invoiceNo: invoice.invoiceNo } : {}),
    ...(attachmentIds.length ? { attachmentIds } : {}),
    count: kept.length,
    deletedAt: new Date(),
  });

  await confirmed(batch.commit());
}

// ---------------------------------------------------------------------------------------------
// One-time import of the old website's data (MySQL export → Firebase)
// ---------------------------------------------------------------------------------------------

const normalizeName = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const num = (value) => round2(parseFloat(value));
const clean = (value) => (value === null || value === undefined ? '' : String(value).trim());

/** "2026-01-30 12:03:41" (old server time) → Date */
function parseOldTimestamp(value, fallbackIso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(clean(value));
  if (match) return new Date(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]);
  const [y, m, d] = String(fallbackIso).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

/**
 * What an import would do, without writing anything.
 * data: { invoices: [{ invoice, items }], customers: [...] } from the old website.
 */
async function planImport(data) {
  const userId = uid();
  const [existingCustomers, existingInvoices] = await Promise.all([
    listCustomers(),
    getDocs(query(collection(db, 'invoices'), where('userId', '==', userId))),
  ]);
  const takenNumbers = new Set(existingInvoices.docs.map((d) => clean(d.data().invoiceNo).toUpperCase()));
  const byName = new Map(existingCustomers.map((c) => [normalizeName(c.name), c]));

  // Old website customers (saved list + names used on invoices)
  const oldCustomers = new Map();
  for (const c of data.customers || []) {
    const name = clean(c.customer_name).replace(/\s+/g, ' ');
    if (!name) continue;
    oldCustomers.set(normalizeName(name), {
      name,
      address1: clean(c.address_line1),
      address2: clean(c.address_line2),
      address3: clean(c.address_line3),
      gstin: clean(c.gstin).toUpperCase(),
    });
  }
  for (const { invoice } of data.invoices || []) {
    const name = clean(invoice.customer_name).replace(/\s+/g, ' ');
    const key = normalizeName(name);
    if (!name) continue;
    const known = oldCustomers.get(key) || { name, address1: '', address2: '', address3: '', gstin: '' };
    if (!known.address1 && clean(invoice.customer_address1)) known.address1 = clean(invoice.customer_address1);
    if (!known.address2 && clean(invoice.customer_address2)) known.address2 = clean(invoice.customer_address2);
    if (!known.gstin && clean(invoice.customer_gstin)) known.gstin = clean(invoice.customer_gstin).toUpperCase();
    oldCustomers.set(key, known);
  }

  const customerPlan = [...oldCustomers.entries()].map(([key, details]) => {
    const existing = byName.get(key);
    const fill = {};
    if (existing) {
      for (const field of ['address1', 'address2', 'address3', 'gstin']) {
        if (details[field] && !existing[field]) fill[field] = details[field];
      }
    }
    return { key, details, existing, fill };
  });

  const invoicePlan = (data.invoices || []).map(({ invoice, items }) => {
    const invoiceNo = clean(invoice.invoice_no);
    return { invoiceNo, invoice, items: items || [], skip: !invoiceNo || takenNumbers.has(invoiceNo.toUpperCase()) };
  });

  return {
    customersToCreate: customerPlan.filter((c) => !c.existing).length,
    customersToUpdate: customerPlan.filter((c) => c.existing && Object.keys(c.fill).length).length,
    invoicesToImport: invoicePlan.filter((i) => !i.skip).length,
    invoicesAlreadyThere: invoicePlan.filter((i) => i.skip).length,
    customerPlan,
    invoicePlan,
  };
}

/** Imports the old invoices (not into the ledger: they are history) and their customers. */
async function importOldData(data) {
  const userId = uid();
  const plan = await planImport(data);
  const now = new Date();
  const writes = [];

  // Customers: create the missing ones, fill in missing address/GSTIN of existing ones
  const customerIdByKey = new Map();
  for (const c of plan.customerPlan) {
    if (c.existing) {
      customerIdByKey.set(c.key, c.existing.id);
      if (Object.keys(c.fill).length || !c.existing.invoiceCustomer) {
        writes.push((batch) =>
          batch.update(doc(db, 'customers', c.existing.id), { ...c.fill, invoiceCustomer: true, updatedAt: now })
        );
      }
    } else {
      const ref = doc(collection(db, 'customers'));
      customerIdByKey.set(c.key, ref.id);
      writes.push((batch) => batch.set(ref, { ...newCustomerData(userId, c.details.name, {
        address1: c.details.address1, address2: c.details.address2, address3: c.details.address3, gstin: c.details.gstin,
      }), source: 'invoice-import' }));
    }
  }

  // Invoices (history only: no ledger entries, so balances do not change)
  for (const entry of plan.invoicePlan) {
    if (entry.skip) continue;
    const inv = entry.invoice;
    const invoiceDate = clean(inv.invoice_date).slice(0, 10);
    const key = normalizeName(inv.customer_name);
    const customer = plan.customerPlan.find((c) => c.key === key)?.details || {};
    const items = entry.items
      .slice()
      .sort((a, b) => (Number(a.s_no) || 0) - (Number(b.s_no) || 0))
      .map((item, index) => ({
        sNo: index + 1,
        name: clean(item.item_name),
        gstRate: num(item.gst_rate) || 18,
        qty: Number(item.quantity) || 0,
        rate: num(item.rate),
        amount: num(item.amount),
        cgst: num(item.cgst),
        sgst: num(item.sgst),
        igst: num(item.igst),
        total: num(item.total),
      }));
    const isInterState = items.some((item) => item.igst > 0);
    const totalTax = num(inv.total_tax);
    const parsedNo = parseInvoiceNo(entry.invoiceNo);
    const ref = doc(collection(db, 'invoices'));
    writes.push((batch) =>
      batch.set(ref, {
        userId,
        invoiceNo: entry.invoiceNo,
        fy: parsedNo ? parsedNo.fy : financialYear(invoiceDate),
        seq: parsedNo ? parsedNo.seq : 0,
        invoiceDate,
        customerId: customerIdByKey.get(key) || null,
        customerName: clean(inv.customer_name).replace(/\s+/g, ' '),
        customerGstin: clean(inv.customer_gstin).toUpperCase() || customer.gstin || '',
        customerAddress1: clean(inv.customer_address1) || customer.address1 || '',
        customerAddress2: clean(inv.customer_address2) || customer.address2 || '',
        customerAddress3: customer.address3 || '',
        items,
        amountBeforeTax: num(inv.amount_before_tax),
        discountType: inv.discount_type === 'percent' ? 'percent' : 'fixed',
        discountValue: num(inv.discount_value),
        discountAmount: num(inv.discount_amount),
        amountAfterDiscount: num(inv.amount_after_discount),
        cgst: isInterState ? 0 : round2(totalTax / 2),
        sgst: isInterState ? 0 : round2(totalTax / 2),
        igst: isInterState ? totalTax : 0,
        totalTax,
        totalAfterTax: num(inv.total_after_tax),
        amountInWords: '',
        isInterState,
        paidNow: false,
        transactionId: null,
        paymentTransactionId: null,
        attachmentId: null,
        source: 'import',
        createdAt: parseOldTimestamp(inv.created_at, invoiceDate),
        updatedAt: now,
      })
    );
  }

  // Firestore batches hold up to 500 writes
  for (let start = 0; start < writes.length; start += 400) {
    const batch = writeBatch(db);
    writes.slice(start, start + 400).forEach((write) => write(batch));
    await confirmed(batch.commit());
  }

  return {
    customersCreated: plan.customersToCreate,
    customersUpdated: plan.customersToUpdate,
    invoicesImported: plan.invoicesToImport,
    invoicesAlreadyThere: plan.invoicesAlreadyThere,
  };
}

// ---------------------------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------------------------

let authResolved = false;

window.InvoiceDB = {
  isEmulator: useEmulator,
  get authResolved() {
    return authResolved;
  },
  currentUser: () => auth.currentUser,
  signIn: (email, password) => signInWithEmailAndPassword(auth, email.trim(), password),
  signOut: () => signOut(auth),
  resetPassword: (email) => sendPasswordResetEmail(auth, email.trim()),
  financialYear,
  parseInvoiceNo,
  listCustomers,
  listStockItems,
  saveCustomer,
  getNextInvoiceNo,
  findInvoiceIdByNo,
  listInvoices,
  getInvoice,
  ledgerStatus,
  saveInvoice,
  deleteInvoice,
  planImport: async (data) => {
    const plan = await planImport(data);
    return {
      customersToCreate: plan.customersToCreate,
      customersToUpdate: plan.customersToUpdate,
      invoicesToImport: plan.invoicesToImport,
      invoicesAlreadyThere: plan.invoicesAlreadyThere,
    };
  },
  importOldData,
};

onAuthStateChanged(auth, (user) => {
  authResolved = true;
  window.dispatchEvent(new CustomEvent('invoicedb-auth', { detail: { user } }));
});
