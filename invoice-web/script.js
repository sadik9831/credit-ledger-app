// GST Invoice website — screen logic.
// Data is saved in Firebase (same database and login as the Credit Ledger app) through
// firebase-data.js (window.InvoiceDB). Scanning (OCR) lives in ocr.js.

const SELLER_GSTIN = '37GOMPS6036E1ZH';

// Store original date for cancel functionality
let originalDate = '';
let isDateEditing = false;

// Track if we're editing an existing invoice
let isEditingMode = false;
let currentEditInvoiceId = null;
let currentEditInvoice = null;
let isSaving = false;

// All of the app's customers, and the GST invoice customers shown in this website's list
let allCustomers = [];
// Stock items (from the app's Stock screen) offered in the item name boxes
let allStockItems = [];
let customers = [];
let appStarted = false;

function DB() {
  if (!window.InvoiceDB) throw new Error('Still connecting to the database. Please wait a moment and try again.');
  return window.InvoiceDB;
}

// ============ SMALL HELPERS ============

/** Today as YYYY-MM-DD in local time (toISOString() would give yesterday before 5:30 AM IST). */
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatRupees(amount) {
  return '₹' + (Number(amount) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function friendlyError(error) {
  const code = (error && error.code) || '';
  const messages = {
    'permission-denied': 'Not allowed. Please log out and log in again.',
    unavailable: 'No internet connection. Please check the connection and try again.',
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'No account with this email.',
    'auth/invalid-email': 'Please enter a valid email address.',
    'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
    'auth/network-request-failed': 'No internet connection. Please check the connection and try again.',
  };
  return messages[code] || (error && error.message) || 'Something went wrong.';
}

function setStatus(el, text, className, hideAfterMs) {
  if (!el) return;
  el.textContent = text;
  el.className = className;
  el.style.display = 'block';
  if (hideAfterMs) {
    setTimeout(() => {
      if (el.textContent === text) el.style.display = 'none';
    }, hideAfterMs);
  }
}

// ============ LOGIN ============

function onAuthChanged(user) {
  const overlay = document.getElementById('login-overlay');
  document.getElementById('login-checking').style.display = 'none';
  if (user) {
    overlay.style.display = 'none';
    document.getElementById('account-email').textContent = user.email || '';
    if (!appStarted) {
      appStarted = true;
      startApp();
    }
  } else {
    if (appStarted) {
      location.reload(); // logged out: start clean
      return;
    }
    overlay.style.display = 'flex';
    document.getElementById('login-fields').style.display = 'block';
  }
}

window.addEventListener('invoicedb-auth', (event) => onAuthChanged(event.detail.user));

// If the database script cannot load (no internet / blocked), say so instead of waiting forever
setTimeout(() => {
  if (!window.InvoiceDB || !window.InvoiceDB.authResolved) {
    setStatus(
      document.getElementById('login-checking'),
      'Could not connect to the server. Please check the internet connection and reload the page.',
      'error'
    );
  }
}, 20000);

async function handleLogin(event) {
  event.preventDefault();
  const button = document.getElementById('login-btn');
  const errorEl = document.getElementById('login-error');
  errorEl.textContent = '';
  button.disabled = true;
  button.textContent = 'Logging in...';
  try {
    await DB().signIn(document.getElementById('login-email').value, document.getElementById('login-password').value);
  } catch (error) {
    errorEl.textContent = friendlyError(error);
  } finally {
    button.disabled = false;
    button.textContent = 'Log in';
  }
}

async function handleForgotPassword() {
  const email = document.getElementById('login-email').value.trim();
  const errorEl = document.getElementById('login-error');
  if (!email) {
    errorEl.textContent = 'Type your email above first, then tap "Forgot password?".';
    return;
  }
  try {
    await DB().resetPassword(email);
    alert(`A password reset link was sent to ${email}.`);
  } catch (error) {
    errorEl.textContent = friendlyError(error);
  }
}

async function handleLogout() {
  if (!confirm('Log out of the invoice website?')) return;
  try {
    await DB().signOut();
  } catch (error) {
    alert('Could not log out: ' + friendlyError(error));
  }
}

// ============ ERRORS ============
// Anything that goes wrong is shown at the top of the page (so it can be reported), instead of
// the page silently half-working.

function showPageError(message) {
  const text = String(message || '').trim();
  if (!text || /^Script error\.?$/i.test(text) || /ResizeObserver loop/i.test(text)) return;
  const box = document.getElementById('page-error');
  if (!box) return;
  box.textContent = `⚠ Something went wrong: ${text}. Please reload the page. If it happens again, send a screenshot of this message.`;
  box.style.display = 'block';
}

window.addEventListener('error', (event) => showPageError(event.message));
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  showPageError(reason && reason.message ? reason.message : String(reason));
});

/** Runs one start-up step; a failing step is reported but does not stop the others. */
async function startStep(name, step) {
  try {
    await step();
  } catch (error) {
    console.error(`Start-up step "${name}" failed:`, error);
    showPageError(`${name}: ${friendlyError(error)}`);
  }
}

// ============ START ============

async function startApp() {
  document.getElementById('save-pdf-btn').textContent = saveButtonLabel();

  // Add one default item row
  await startStep('items', () => addItem());

  document.getElementById('customer-gstin').addEventListener('input', function () {
    recalculate();
    updateTaxColumns();
  });

  // Auto-convert any OCR or typed backslashes (\) to forward slashes (/) in address fields
  ['customer-address1', 'customer-address2', 'customer-address3'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', function () {
        if (this.value.includes('\\')) {
          const start = this.selectionStart;
          this.value = this.value.replace(/\\/g, '/');
          if (start !== null) this.setSelectionRange(start, start);
        }
      });
    }
  });

  await Promise.all([startStep('invoice number', fetchInvoiceData), startStep('customers', loadCustomers)]);
  await startStep('customer', () => {
    selectCustomer();
    preselectCustomerFromLink();
  });
  await startStep('tax', () => updateTaxColumns());
}

/** ?customer=<id> in the link (used when the app opens this page for a customer) selects them. */
function preselectCustomerFromLink() {
  const id = new URLSearchParams(location.search).get('customer');
  if (!id || !ensureCustomerOption(id)) return;
  document.getElementById('customer-dropdown').value = id;
  selectCustomer();
}

// ============ INVOICE NUMBER & DATE ============

async function fetchInvoiceData() {
  const invoiceNoStatus = document.getElementById('invoice-no-status');
  const invoiceDateStatus = document.getElementById('invoice-date-status');
  setStatus(invoiceNoStatus, 'Loading invoice number...', 'loading pdf-hide');
  invoiceDateStatus.style.display = 'none';

  const iso = todayISO();
  setInvoiceDate(iso);
  try {
    document.getElementById('invoice-no').value = await DB().getNextInvoiceNo(iso);
    setStatus(invoiceNoStatus, 'Next invoice number loaded', 'success pdf-hide', 3000);
  } catch (error) {
    console.error('Error loading the next invoice number:', error);
    setStatus(
      invoiceNoStatus,
      'Could not load the next invoice number (' + friendlyError(error) + '). Type it, or tap "Refresh Invoice Data".',
      'error pdf-hide'
    );
  }
}

// Function to set the invoice date and update display
function setInvoiceDate(dateString) {
  const dateInput = document.getElementById('invoice-date');
  const dateText = document.getElementById('date-text');

  dateInput.value = dateString; // yyyy-mm-dd format for input

  // Convert to dd-mm-yyyy for display
  const [year, month, day] = dateString.split('-');
  dateText.textContent = `${day}-${month}-${year}`;

  originalDate = dateString;
}

// Function to enable date editing
function enableDateEdit() {
  if (isDateEditing) return;

  isDateEditing = true;
  const dateInput = document.getElementById('invoice-date');
  document.getElementById('invoice-date-display').classList.add('hidden');
  dateInput.classList.add('active');
  document.getElementById('date-actions').classList.add('active');

  // Store current date as original for cancel
  originalDate = dateInput.value;
  dateInput.focus();
}

// Function to save date edit
function saveDateEdit() {
  const newDate = document.getElementById('invoice-date').value;
  if (!newDate) {
    alert('Please select a valid date');
    return;
  }
  const previousDate = originalDate;
  setInvoiceDate(newDate);
  exitDateEdit();
  updateNumberForYear(previousDate, newDate);
}

/** The form's date box (always shown on screen) was changed. */
function onInvoiceDateChange() {
  if (isDateEditing) return; // the old click-to-edit date handles it
  const dateInput = document.getElementById('invoice-date');
  if (!dateInput.value) {
    dateInput.value = originalDate; // cleared: keep the previous date
    return;
  }
  const previousDate = originalDate;
  setInvoiceDate(dateInput.value);
  updateNumberForYear(previousDate, dateInput.value);
}

/** A date in another financial year needs a number from that year's series. */
function updateNumberForYear(previousDate, newDate) {
  if (!isEditingMode && previousDate && DB().financialYear(previousDate) !== DB().financialYear(newDate)) {
    const status = document.getElementById('invoice-no-status');
    setStatus(status, 'Loading invoice number for that financial year...', 'loading pdf-hide');
    DB()
      .getNextInvoiceNo(newDate)
      .then((no) => {
        document.getElementById('invoice-no').value = no;
        setStatus(status, 'Invoice number changed to the ' + DB().financialYear(newDate) + ' series', 'success pdf-hide', 4000);
      })
      .catch((error) => setStatus(status, friendlyError(error), 'error pdf-hide'));
  }
}

// Function to cancel date edit
function cancelDateEdit() {
  document.getElementById('invoice-date').value = originalDate;
  setInvoiceDate(originalDate);
  exitDateEdit();
}

// Function to exit date edit mode
function exitDateEdit() {
  isDateEditing = false;
  document.getElementById('invoice-date-display').classList.remove('hidden');
  document.getElementById('invoice-date').classList.remove('active');
  document.getElementById('date-actions').classList.remove('active');
}

// Handle date input blur
function handleDateBlur() {
  // Small delay to allow button clicks to register
  setTimeout(() => {
    if (isDateEditing && !document.querySelector('.date-actions:hover')) {
      saveDateEdit();
    }
  }, 150);
}

// Handle keyboard shortcuts for date editing
function handleDateKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    saveDateEdit();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelDateEdit();
  }
}

// Function to manually refresh invoice data
function refreshInvoiceData() {
  if (isEditingMode) {
    alert(`You are editing invoice ${currentEditInvoice ? currentEditInvoice.invoiceNo : ''}. Tap "New Invoice" first.`);
    return;
  }
  fetchInvoiceData();
}

// ============ ITEMS & CALCULATION ============

/**
 * Item rows. The price can be typed in any of three boxes, and the row remembers which one
 * (row.dataset.basis) so the typed figure stays exact when the invoice is recalculated:
 *   rate   — price per piece before GST (amount = qty × rate)
 *   amount — line amount before GST
 *   total  — line amount WITH GST (amount = total ÷ 1.18)
 */
function addItem(item) {
  const tbody = document.getElementById('item-body');
  const row = document.createElement('tr');
  row.innerHTML = `
  <td class="sno"></td>
  <td><input type="text" autocomplete="off" oninput="onItemNameInput(this)" onfocus="showStockSuggestions(this)" onblur="hideStockSuggestionsSoon(this)" onchange="recalculate(this)" /><div class="stock-suggest pdf-hide"></div><span class="stock-note pdf-hide"></span><span class="assembly-note pdf-hide"></span><button type="button" class="unit-toggle pdf-hide" onclick="toggleRowPack(this)"></button></td>
  <td>18%</td>
  <td><input type="number" value="1" min="0" step="any" onchange="recalculate(this)" /><span class="qty-unit pdf-hide"></span></td>
  <td><input type="number" class="rate-input money-input" value="0" min="0" step="0.01" onchange="recalculate(this)" /></td>
  <td class="amount"><input type="number" class="amount-input money-input" value="0.00" min="0" step="0.01" onchange="recalculate(this)" /></td>
  <td class="cgst">0.00</td>
  <td class="sgst">0.00</td>
  <td class="igst">0.00</td>
  <td><input type="number" class="total-input money-input" value="0.00" min="0" step="0.01" onchange="recalculate(this)" /></td>
  <td class="pdf-hide"><button onclick="deleteItem(this)" class="delete-btn">×</button></td>
`;
  row.dataset.basis = 'rate';
  if (item) {
    // Values set as properties, so names with quotes or < > show correctly
    row.children[1].children[0].value = item.name || '';
    row.children[2].textContent = `${parseInt(item.gstRate, 10) || 18}%`;
    row.children[3].children[0].value = item.qty;
    row.children[4].children[0].value = item.rate;
    row.children[5].children[0].value = (Number(item.amount) || 0).toFixed(2);
    row.children[9].children[0].value = (Number(item.total) || 0).toFixed(2);
    if (item.basis === 'amount' || item.basis === 'total') {
      row.dataset.basis = item.basis;
      row.dataset.entered = String(item.basis === 'total' ? item.total : item.amount);
    }
    if (Number(item.rateExact) > 0) row.dataset.rateExact = String(item.rateExact);
    if (item.itemId) row.dataset.itemId = String(item.itemId);
    if (item.unitLabel && Number(item.perUnit) > 0) {
      row.dataset.unitLabel = String(item.unitLabel);
      row.dataset.perUnit = String(item.perUnit);
    }
    // A hose assembly (hose-assembly.js): its parts go out of stock when the invoice is saved
    if (item.assembly && Array.isArray(item.assembly.parts)) row.dataset.assembly = JSON.stringify(item.assembly);
  }
  tbody.appendChild(row);
  showQtyUnit(row);
  showStockNote(row);
  updateSerialNumbers();
  if (!item) recalculate();
}

// ============ STOCK ============

/** Loads the stock items for the item boxes' suggestions. */
async function loadStockItems() {
  try {
    allStockItems = await DB().listStockItems();
  } catch (error) {
    console.warn('Stock items not loaded', error);
    allStockItems = [];
  }
  document.querySelectorAll('#item-body tr').forEach(showStockNote);
  showAssemblyButton();
}

/** The item's pack (1 Can = 26 L), when it has one. */
function packOfItem(item) {
  return item && item.packName && item.packQty > 0 ? { label: item.packName, qty: item.packQty } : null;
}

/** How many of the item's own unit one typed qty is in this row (1 Can = 26 L → 26). */
function rowPerUnit(row) {
  return Number(row.dataset.perUnit) > 0 ? Number(row.dataset.perUnit) : 1;
}

/** "Can" under the qty box of a row billed by the pack. */
function showQtyUnit(row) {
  const span = row.querySelector('.qty-unit');
  if (span) span.textContent = row.dataset.unitLabel || '';
}

/** Stock items whose name (or brand, size, part no.) has every typed word; names starting so first. */
function stockMatches(typed) {
  const words = String(typed || '').toLowerCase().replace(/''|[”“″]/g, '"').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const starts = (item) => (item.name.toLowerCase().startsWith(words[0]) ? 0 : 1);
  return allStockItems
    .filter((item) => {
      const text = `${item.name} ${item.brand || ''} ${item.size || ''} ${item.partNo || ''}`.toLowerCase().replace(/''|[”“″]/g, '"');
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => starts(a) - starts(b) || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }))
    .slice(0, 6);
}

/** The white list of stock items under an item name box (instead of the phone's see-through list). */
function showStockSuggestions(input) {
  const box = input.parentNode.querySelector('.stock-suggest');
  if (!box) return;
  const row = input.closest('tr');
  const linked = row.dataset.itemId ? allStockItems.find((i) => i.id === row.dataset.itemId) : undefined;
  const matches = linked && linked.name === input.value.trim() ? [] : stockMatches(input.value);
  box.innerHTML = '';
  matches.forEach((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stock-suggest-item';
    const name = document.createElement('span');
    name.className = 'stock-suggest-name';
    name.textContent = item.name;
    const sub = document.createElement('span');
    sub.className = 'stock-suggest-sub';
    const pack = item.sellInPack ? packOfItem(item) : null;
    const price = item.sellPrice > 0 ? ` · ₹${formatIndian(item.sellPrice).replace(/\.00$/, '')}/${pack ? pack.label : UNIT_SHORT[item.unit] || item.unit}` : '';
    sub.textContent = (item.isService ? 'Service' : `In stock ${formatItemStock(item)}`) + price;
    button.append(name, sub);
    // Keep the box focused while tapping (so the list does not close before the tap)
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => pickStockSuggestion(input, item));
    box.appendChild(button);
  });
  box.style.display = matches.length ? 'block' : 'none';
}

function hideStockSuggestionsSoon(input) {
  setTimeout(() => {
    const box = input.parentNode && input.parentNode.querySelector('.stock-suggest');
    if (box) box.style.display = 'none';
  }, 250);
}

/** A stock item tapped in the list: its name goes in the box, the row links to it. */
function pickStockSuggestion(input, item) {
  input.value = item.name;
  onItemNameInput(input);
  const box = input.parentNode.querySelector('.stock-suggest');
  if (box) box.style.display = 'none';
  recalculate(input);
}

/** Bill a row by the pack ("1 Can") or loose in the item's own unit (L); the rate follows. */
function setRowPack(row, byPack) {
  const item = row.dataset.itemId ? allStockItems.find((i) => i.id === row.dataset.itemId) : undefined;
  const pack = packOfItem(item);
  if (!pack || byPack === rowPerUnit(row) > 1) return;
  const rateInput = row.children[4].children[0];
  const current = parseFloat(row.dataset.rateExact || rateInput.value) || 0;
  const wasAuto = row.dataset.autoRate && Math.abs(current - parseFloat(row.dataset.autoRate)) < 0.0001;
  if (byPack) {
    row.dataset.perUnit = String(pack.qty);
    row.dataset.unitLabel = pack.label;
  } else {
    delete row.dataset.perUnit;
    delete row.dataset.unitLabel;
  }
  showQtyUnit(row);
  if (wasAuto && item.sellPrice > 0) {
    fillStockRate(row, item);
  } else if (current > 0) {
    const rate = byPack ? current * pack.qty : current / pack.qty;
    rateInput.value = (Math.round(rate * 100) / 100).toFixed(2);
    row.dataset.basis = 'rate';
    row.dataset.rateExact = String(rate);
    recalculate();
  }
  showStockNote(row);
}

const UNIT_SHORT = { pcs: 'pcs', ft: 'ft', m: 'm', l: 'L', kg: 'kg', set: 'set', box: 'box' };
function formatStockQty(n, unit) {
  const value = Math.round((Number(n) || 0) * 1000) / 1000;
  return `${value < 0 ? '−' : ''}${Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${UNIT_SHORT[unit] || unit || 'pcs'}`;
}

/**
 * An item's stock as the app counts it: oils / greases sold by the can / bucket in cans / buckets
 * ("10 Can", "9 Can + 21 L" for an open can); other items in their unit ("37 ft").
 */
function formatItemStock(item) {
  const countsInPacks = item.sellInPack && item.packName && item.packQty > 0 && (item.unit === 'l' || item.unit === 'kg');
  if (!countsInPacks) return formatStockQty(item.stock, item.unit);
  const value = Math.round((Number(item.stock) || 0) * 1000) / 1000;
  const size = Math.abs(value);
  const whole = Math.floor(Math.round((size / item.packQty) * 1000) / 1000 + 1e-9);
  const rest = Math.max(0, Math.round((size - whole * item.packQty) * 1000) / 1000);
  const parts = [];
  if (whole > 0 || rest === 0) parts.push(`${whole.toLocaleString('en-IN')} ${item.packName}`);
  if (rest > 0) parts.push(formatStockQty(rest, item.unit));
  const text = parts.join(' + ');
  return value < 0 ? (parts.length > 1 ? `−(${text})` : `−${text}`) : text;
}

const findStockItem = (name) => {
  const wanted = String(name || '').trim().toLowerCase();
  return wanted ? allStockItems.find((item) => item.name.toLowerCase() === wanted) : undefined;
};

/**
 * Rate (before GST) for a stock item: its price, or — for a customer whose prices include GST,
 * and for an MRP item — the price with the GST taken out, so the Total is the price.
 */
function stockRateFor(item, row) {
  const gstInside = document.getElementById('gst-included').checked || item.priceIncludesGst;
  // sellPrice is per pack for an item billed by the pack; the row may be by the pack or loose
  const pack = packOfItem(item);
  const perOwnUnit = item.sellInPack && pack ? item.sellPrice / pack.qty : item.sellPrice;
  const price = perOwnUnit * (row ? rowPerUnit(row) : item.sellInPack && pack ? pack.qty : 1);
  return gstInside ? price / 1.18 : price;
}

/** Puts a stock item's rate in a row (exact, so the Total comes out as the price). */
function fillStockRate(row, item) {
  const rateInput = row.children[4].children[0];
  const rate = stockRateFor(item, row);
  rateInput.value = (Math.round(rate * 100) / 100).toFixed(2);
  row.dataset.basis = 'rate';
  row.dataset.rateExact = String(rate);
  row.dataset.autoRate = String(rate);
  recalculate();
}

/** Ticks or clears "prices include GST" (when a customer is chosen: as on their last bill). */
function setGstIncluded(on) {
  const box = document.getElementById('gst-included');
  if (box.checked === on) return;
  box.checked = on;
  onGstIncludedChange();
}

/** Rates filled from stock follow the tick (rates typed by hand stay as they are). */
function onGstIncludedChange() {
  const on = document.getElementById('gst-included').checked;
  document.getElementById('gst-included-hint').textContent = on
    ? "Ticked: a stock item's price is the Total (GST is inside it). Remembered for this customer."
    : "Not ticked: a stock item's price is the Rate, and GST is added on top.";
  document.querySelectorAll('#item-body tr').forEach((row) => {
    if (row.dataset.assembly) return repriceAssemblyRow(row, on);
    const item = row.dataset.itemId ? allStockItems.find((i) => i.id === row.dataset.itemId) : undefined;
    if (!item || !(item.sellPrice > 0) || !row.dataset.autoRate) return;
    const current = parseFloat(row.dataset.rateExact || row.children[4].children[0].value) || 0;
    if (row.dataset.basis === 'rate' && Math.abs(current - parseFloat(row.dataset.autoRate)) < 0.0001) fillStockRate(row, item);
  });
}

/** Typing / picking in an item name box: a stock item name links the row to that item. */
function onItemNameInput(input) {
  const row = input.closest('tr');
  const item = findStockItem(input.value);
  const wasLinked = row.dataset.itemId;
  // A hose assembly row stays one while its name is changed; cleared, or now a stock item: it goes
  if (row.dataset.assembly && (item || !input.value.trim())) {
    delete row.dataset.assembly;
    clearRowPrice(row);
  }
  if (item) {
    row.dataset.itemId = item.id;
    const rateInput = row.children[4].children[0];
    if (wasLinked !== item.id) {
      // Billed by the pack when the item is sold so ("1 Can"), else in its own unit
      const pack = item.sellInPack ? packOfItem(item) : null;
      if (pack) {
        row.dataset.perUnit = String(pack.qty);
        row.dataset.unitLabel = pack.label;
      } else {
        delete row.dataset.perUnit;
        delete row.dataset.unitLabel;
      }
      showQtyUnit(row);
    }
    // Picked just now and no price typed yet: the item's selling price (this website adds 18% GST)
    if (wasLinked !== item.id && !(parseFloat(rateInput.value) > 0) && item.sellPrice > 0) {
      fillStockRate(row, item);
    }
  } else {
    // The item taken out of the box (name cleared, or no longer the picked stock item): its price goes too
    const clearPrice = !input.value.trim() || !!wasLinked;
    delete row.dataset.itemId;
    delete row.dataset.perUnit;
    delete row.dataset.unitLabel;
    showQtyUnit(row);
    if (clearPrice) clearRowPrice(row);
  }
  showStockNote(row);
  showStockSuggestions(input);
}

/** Empties a row's price boxes (Rate, Amount, Total). */
function clearRowPrice(row) {
  row.children[4].children[0].value = '0.00';
  row.dataset.basis = 'rate';
  delete row.dataset.rateExact;
  delete row.dataset.autoRate;
  delete row.dataset.entered;
  recalculate();
}

/** "📦 In stock 37 ft" under a row's name box (not in the PDF). */
function showStockNote(row) {
  showAssemblyNote(row);
  const note = row.querySelector('.stock-note');
  if (!note) return;
  const item = row.dataset.itemId ? allStockItems.find((i) => i.id === row.dataset.itemId) : undefined;
  if (!item) {
    note.textContent = '';
    note.style.display = 'none';
    showPackToggle(row, undefined);
    return;
  }
  // In the item's own unit (1 Can = 26 L)
  const qty = (parseFloat(row.children[3].children[0].value) || 0) * rowPerUnit(row);
  const short = !item.isService && qty > item.stock && !isEditingMode;
  note.textContent = item.isService
    ? '📦 Service (no stock)'
    : short
      ? `📦 Only ${formatItemStock(item)} in stock (you can still sell)`
      : `📦 In stock ${formatItemStock(item)}`;
  note.className = `stock-note pdf-hide${short ? ' short' : ''}`;
  note.style.display = 'block';
  showPackToggle(row, item);
}

/** "Billed by the Can · bill in L" under an item with a pack (hidden for other items). */
function showPackToggle(row, item) {
  const toggle = row.querySelector('.unit-toggle');
  if (!toggle) return;
  const pack = item && !item.isService ? packOfItem(item) : null;
  if (!pack) {
    toggle.style.display = 'none';
    return;
  }
  const own = UNIT_SHORT[item.unit] || item.unit;
  const text = rowPerUnit(row) > 1
    ? `Billed by the ${pack.label} (1 ${pack.label} = ${pack.qty} ${own}) · bill in ${own}`
    : `Billed in ${own} · bill by the ${pack.label}`;
  if (toggle.textContent !== text) toggle.textContent = text;
  toggle.style.display = 'block';
}

/** The switch under a row: by the pack ↔ loose. */
function toggleRowPack(button) {
  const row = button.closest('tr');
  setRowPack(row, !(rowPerUnit(row) > 1));
}

/** "+ Add Item" under the item cards: adds a card and puts the cursor in its name box. */
function addItemFromButton() {
  addItem();
  const rows = document.querySelectorAll('#item-body tr');
  const nameInput = rows[rows.length - 1].children[1].children[0];
  nameInput.scrollIntoView({ block: 'center', behavior: 'smooth' });
  nameInput.focus({ preventScroll: true });
}

function deleteItem(button) {
  button.closest('tr').remove();
  updateSerialNumbers();
  recalculate();
}

function updateSerialNumbers() {
  document.querySelectorAll('#item-body tr').forEach((row, index) => {
    row.querySelector('.sno').textContent = index + 1;
  });
}

function getStateCode(gst) {
  return gst && gst.length >= 2 ? gst.substring(0, 2) : null;
}

/**
 * IGST only when the customer's GSTIN is from another state. Customers without a GSTIN are
 * charged CGST + SGST (the old check treated them as another state and charged IGST).
 */
function isInterStateSale() {
  const customerState = getStateCode(document.getElementById('customer-gstin').value.trim());
  return !!customerState && customerState !== getStateCode(SELLER_GSTIN);
}

/** 100000 → "1,00,000.00" (Indian commas: lakhs and crores). */
function formatIndian(value) {
  const n = Number(value) || 0;
  const [whole, paise] = Math.abs(n).toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/(\d)(?=(\d{2})+$)/g, '$1,')},${last3}` : last3;
  return `${n < 0 ? '-' : ''}${grouped}.${paise}`;
}

/** A shown amount ("1,00,000.00") as a number. */
function readAmount(el) {
  return parseFloat(String((el && el.textContent) || '').replace(/,/g, '')) || 0;
}

function recalculate(changedInput) {
  const rows = document.querySelectorAll('#item-body tr');
  let amountTotal = 0,
    cgstTotal = 0,
    sgstTotal = 0,
    igstTotal = 0;
  const isInterState = isInterStateSale();

  rows.forEach((row) => {
    showStockNote(row); // "only 5 ft in stock" follows the quantity
    const qtyInput = row.children[3].children[0];
    const rateInput = row.children[4].children[0];
    const amountInput = row.children[5].children[0];
    const totalInput = row.children[9].children[0];
    const qty = parseFloat(qtyInput.value) || 0;

    // Which box holds the figure the user typed. Changing the quantity keeps the price per piece
    // (exactly, also when it was worked out from a typed total).
    if (changedInput === rateInput) {
      row.dataset.basis = 'rate';
      delete row.dataset.rateExact;
    } else if (changedInput === qtyInput) {
      row.dataset.basis = 'rate';
    } else if (changedInput === amountInput || changedInput === totalInput) {
      row.dataset.basis = changedInput === amountInput ? 'amount' : 'total';
      row.dataset.entered = String(parseFloat(changedInput.value) || 0);
    }
    const basis = row.dataset.basis || 'rate';
    const entered = parseFloat(row.dataset.entered) || 0;

    let rate, amount, total;
    if (basis === 'total') {
      total = entered;
      amount = total / 1.18;
      rate = qty ? amount / qty : 0;
    } else if (basis === 'amount') {
      amount = entered;
      rate = qty ? amount / qty : 0;
      total = amount * 1.18;
    } else {
      rate = parseFloat(row.dataset.rateExact || rateInput.value) || 0;
      amount = qty * rate;
      total = amount * 1.18;
    }
    if (basis !== 'rate') row.dataset.rateExact = String(rate);
    let cgst = 0,
      sgst = 0,
      igst = 0;
    if (isInterState) igst = amount * 0.18;
    else {
      cgst = amount * 0.09;
      sgst = amount * 0.09;
    }

    // Show the figures with 2 decimals. The typed box keeps its exact value (only re-formatted when
    // it has at most 2 decimals, e.g. "1180" → "1180.00").
    const hasPaiseOnly = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
    const show = (input, value, typed) => {
      if (!typed || hasPaiseOnly(value)) input.value = value.toFixed(2);
    };
    show(rateInput, rate, basis === 'rate' && !row.dataset.rateExact);
    show(amountInput, amount, basis === 'amount');
    show(totalInput, total, basis === 'total');

    row.querySelector('.cgst').textContent = formatIndian(cgst);
    row.querySelector('.sgst').textContent = formatIndian(sgst);
    row.querySelector('.igst').textContent = formatIndian(igst);

    amountTotal += amount;
    cgstTotal += cgst;
    sgstTotal += sgst;
    igstTotal += igst;
  });

  // Calculate discount
  const discountValue = parseFloat(document.getElementById('discount-value').value) || 0;
  const discountType = document.getElementById('discount-type').value;
  let discountAmount = discountType === 'percent' ? (amountTotal * discountValue) / 100 : discountValue;

  // Ensure discount doesn't exceed total
  if (discountAmount > amountTotal) {
    discountAmount = amountTotal;
    if (discountType === 'fixed') {
      document.getElementById('discount-value').value = amountTotal.toFixed(2);
    }
  }

  const amountAfterDiscount = amountTotal - discountAmount;

  // Tax is charged on the discounted amount
  const taxOnDiscountedAmount = (cgstTotal + sgstTotal + igstTotal) * (amountAfterDiscount / (amountTotal || 1));
  let finalCgst = 0,
    finalSgst = 0,
    finalIgst = 0;
  if (isInterState) finalIgst = taxOnDiscountedAmount;
  else {
    finalCgst = taxOnDiscountedAmount / 2;
    finalSgst = taxOnDiscountedAmount / 2;
  }

  const finalGrandTotal = amountAfterDiscount + taxOnDiscountedAmount;

  document.getElementById('amount-total').textContent = formatIndian(amountTotal);
  document.getElementById('discount-amount').textContent = formatIndian(discountAmount);
  document.getElementById('amount-after-discount').textContent = formatIndian(amountAfterDiscount);
  document.getElementById('cgst-total').textContent = formatIndian(finalCgst);
  document.getElementById('sgst-total').textContent = formatIndian(finalSgst);
  document.getElementById('igst-total').textContent = formatIndian(finalIgst);
  document.getElementById('tax-total').textContent = formatIndian(taxOnDiscountedAmount);
  document.getElementById('grand-total').textContent = formatIndian(finalGrandTotal);
  document.getElementById('amount-words').textContent = numberToWords(finalGrandTotal);
  document.getElementById('grand-total-bold').textContent = formatIndian(finalGrandTotal);
  document.getElementById('amount-words-bold').textContent = numberToWords(finalGrandTotal);

  // Update discount display for PDF
  document.getElementById('discount-type-text').textContent =
    discountType === 'percent' ? discountValue + '%' : '₹' + discountValue;

  updateTaxColumns();
}

function updateTaxColumns() {
  const isInterState = isInterStateSale();

  // Show/hide tax columns in the invoice table
  document.querySelectorAll('.cgst, .sgst').forEach((el) => {
    el.style.display = isInterState ? 'none' : '';
  });
  document.querySelectorAll('.igst').forEach((el) => {
    el.style.display = isInterState ? '' : 'none';
  });

  // Show/hide tax headers in the table
  document.querySelectorAll('.invoice-table th').forEach((th) => {
    if (th.textContent === 'CGST' || th.textContent === 'SGST') th.style.display = isInterState ? 'none' : '';
    if (th.textContent === 'IGST') th.style.display = isInterState ? '' : 'none';
  });

  // Show/hide totals section tax lines
  document.getElementById('cgst-row').style.display = isInterState ? 'none' : '';
  document.getElementById('sgst-row').style.display = isInterState ? 'none' : '';
  document.getElementById('igst-row').style.display = isInterState ? '' : 'none';
}

function numberToWords(num) {
  const a = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  if (typeof num === 'string') num = parseFloat(num);
  if (isNaN(num)) return 'Zero Rupees Only';

  let [rupees, paise] = num.toFixed(2).split('.');
  rupees = parseInt(rupees, 10);
  paise = parseInt(paise, 10);

  function inWords(n) {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? ' ' + a[n % 10] : '');
    if (n < 1000) return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + inWords(n % 100) : '');
    if (n < 100000) return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + inWords(n % 1000) : '');
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + inWords(n % 100000) : '');
    return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + inWords(n % 10000000) : '');
  }

  let words = '';
  if (rupees > 0) words += inWords(rupees) + ' Rupees';
  if (paise > 0) words += (words ? ' and ' : '') + inWords(paise) + ' Paise';
  if (!words) words = 'Zero Rupees';
  return words + ' Only';
}

// ============ CUSTOMERS ============

async function loadCustomers() {
  const customerLoading = document.getElementById('customer-loading');
  const customerDropdown = document.getElementById('customer-dropdown');
  const selected = customerDropdown.value;

  try {
    setStatus(customerLoading, 'Loading customers...', 'loading');
    allCustomers = await DB().listCustomers();
    loadStockItems(); // item name suggestions (not awaited: customers show first)
    // Only GST invoice customers in the list (ledger customers stay in the app; a selected one stays listed)
    customers = allCustomers.filter((c) => c.forInvoices || c.id === selected);
    renderCustomerOptions();
    customerLoading.style.display = 'none';
  } catch (error) {
    console.error('Error loading customers:', error);
    setStatus(customerLoading, 'Error loading customers: ' + friendlyError(error), 'error', 6000);
  }
}

const searchableText = (c) => `${c.name} ${c.place} ${c.gstin} ${c.address1} ${c.address2} ${c.address3}`.toLowerCase();

/** Fills the dropdown with the invoice customers that match the search box. */
function renderCustomerOptions() {
  const dropdown = document.getElementById('customer-dropdown');
  const search = document.getElementById('customer-search').value.trim().toLowerCase();
  const words = search.split(/\s+/).filter(Boolean);
  const matches = customers.filter((c) => words.every((w) => searchableText(c).includes(w)));
  const selected = dropdown.value;

  dropdown.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = search ? `-- ${matches.length} found --` : '-- Select Customer --';
  const addNew = document.createElement('option');
  addNew.value = 'new';
  addNew.textContent = '+ Add New Customer';
  dropdown.append(placeholder, addNew);
  matches.forEach((customer) => {
    const option = document.createElement('option');
    option.value = customer.id;
    option.textContent = customer.name + (customer.place ? ` (${customer.place})` : '');
    dropdown.appendChild(option);
  });
  if (selected === 'new' || matches.some((c) => c.id === selected)) dropdown.value = selected;

  document.getElementById('customer-count').textContent = search
    ? `${matches.length} of ${customers.length} customers`
    : `${customers.length} GST invoice customers`;
  return matches;
}

/** Search box: narrows the list; with exactly one match it is selected straight away. */
function filterCustomerList() {
  const dropdown = document.getElementById('customer-dropdown');
  const before = dropdown.value;
  const matches = renderCustomerOptions();
  if (before === 'new') return; // typing a new customer: leave it alone
  if (matches.length === 1 && dropdown.value !== matches[0].id) {
    dropdown.value = matches[0].id;
    selectCustomer();
  } else if (before && dropdown.value !== before) {
    selectCustomer(); // the selected customer is no longer in the list
  }
}

/** Makes sure a customer (e.g. a ledger customer chosen another way) is in the list and visible. */
function ensureCustomerOption(customerId) {
  const customer = allCustomers.find((c) => c.id === customerId);
  if (!customer) return false;
  if (!customers.some((c) => c.id === customerId)) {
    customers = [...customers, customer].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  }
  document.getElementById('customer-search').value = '';
  renderCustomerOptions();
  return true;
}

/** The scanner is only for filling in a new customer. */
function updateOCRVisibility() {
  const show = !isEditingMode && document.getElementById('customer-dropdown').value === 'new';
  document.getElementById('ocr-section').style.display = show ? 'block' : 'none';
}

/** The customer this invoice is for: { id (null = new), name }, or null. */
function getSelectedCustomer() {
  const dropdown = document.getElementById('customer-dropdown');
  if (dropdown.value === 'new') {
    return { id: null, name: document.getElementById('customer-name').value.trim().replace(/\s+/g, ' ') };
  }
  const customer = allCustomers.find((c) => c.id === dropdown.value);
  if (customer) return { id: customer.id, name: customer.name };
  if (isEditingMode && currentEditInvoice) {
    return { id: currentEditInvoice.customerId || null, name: currentEditInvoice.customerName || '' };
  }
  return null;
}

// Handle customer selection
function selectCustomer() {
  const dropdown = document.getElementById('customer-dropdown');
  const nameInput = document.getElementById('customer-name');

  if (dropdown.value === 'new') {
    nameInput.style.display = 'block';
    nameInput.focus();
    clearCustomerFields();
  } else if (dropdown.value === '') {
    nameInput.style.display = 'none';
    clearCustomerFields();
  } else {
    nameInput.style.display = 'none';
    fillCustomerData(dropdown.value);
  }
  updateOCRVisibility();
}

// Fill customer data from selection
function fillCustomerData(customerId) {
  const customer = allCustomers.find((c) => c.id === customerId);
  if (!customer) return;
  document.getElementById('customer-address1').value = customer.address1 || '';
  document.getElementById('customer-address2').value = customer.address2 || '';
  document.getElementById('customer-address3').value = customer.address3 || '';
  document.getElementById('customer-gstin').value = customer.gstin || '';
  showCustomerLinkNote(customer);
  setGstIncluded(!!customer.pricesIncludeGst);
  recalculate();
  updateTaxColumns();
}

// Clear customer fields
function clearCustomerFields() {
  document.getElementById('customer-address1').value = '';
  document.getElementById('customer-address2').value = '';
  document.getElementById('customer-address3').value = '';
  document.getElementById('customer-gstin').value = '';
  showCustomerLinkNote(null);
  setGstIncluded(false);
  recalculate();
  updateTaxColumns();
}

/** A linked billing name (set in the app): say whose account the bill goes to. */
function showCustomerLinkNote(customer) {
  const note = document.getElementById('customer-link-note');
  if (!note) return;
  const account = customer && customer.ledgerCustomerId ? allCustomers.find((c) => c.id === customer.ledgerCustomerId) : null;
  if (account) {
    note.textContent = `🔗 This bill goes into ${account.name}'s account in the app.`;
    note.style.display = 'block';
  } else {
    note.textContent = '';
    note.style.display = 'none';
  }
}

/**
 * For a typed new name: the existing customer with the same name (also ledger customers that are
 * not in the invoice list), if the user wants to use them.
 */
function existingCustomerWithName(name) {
  const wanted = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return allCustomers.find((c) => c.name.toLowerCase().replace(/\s+/g, ' ') === wanted) || null;
}

// Save current customer data (address lines and GSTIN, for future invoices)
async function saveCurrentCustomer() {
  if (isEditingMode) {
    alert('Cannot save customer details while editing an invoice. Customer information is stored with the invoice.');
    return;
  }

  const selected = getSelectedCustomer();
  if (!selected || !selected.name) {
    alert('Please select or enter a customer name');
    return;
  }

  let customerId = selected.id;
  if (!customerId) {
    const existing = existingCustomerWithName(selected.name);
    if (existing && confirm(`A customer named "${existing.name}" is already in your list.\n\nUpdate that customer instead of adding a new one?`)) {
      customerId = existing.id;
    }
  }

  try {
    const savedId = await DB().saveCustomer({
      id: customerId,
      name: selected.name,
      address1: document.getElementById('customer-address1').value,
      address2: document.getElementById('customer-address2').value,
      address3: document.getElementById('customer-address3').value,
      gstin: document.getElementById('customer-gstin').value,
    });
    await loadCustomers();
    ensureCustomerOption(savedId);
    const dropdown = document.getElementById('customer-dropdown');
    dropdown.value = savedId;
    document.getElementById('customer-name').style.display = 'none';
    updateOCRVisibility();
    alert('Customer saved successfully! (It is also in the Credit Ledger app.)');
  } catch (error) {
    console.error('Error saving customer:', error);
    alert('Error saving customer: ' + friendlyError(error));
  }
}

// Refresh customer list
async function refreshCustomers() {
  await loadCustomers();
  if (!isEditingMode) selectCustomer();
}

// ============ SAVE (PDF + DATABASE) ============

function collectItems() {
  const items = [];
  document.querySelectorAll('#item-body tr').forEach((row) => {
    const name = row.children[1].children[0].value;
    if (!name.trim()) return;
    const qty = parseFloat(row.children[3].children[0].value) || 0;
    const rate = parseFloat(row.children[4].children[0].value) || 0;
    items.push({
      name: name.trim(),
      gstRate: parseFloat(row.children[2].textContent.replace('%', '')) || 18,
      qty,
      rate,
      amount: parseFloat(row.children[5].children[0].value) || qty * rate,
      cgst: readAmount(row.querySelector('.cgst')),
      sgst: readAmount(row.querySelector('.sgst')),
      igst: readAmount(row.querySelector('.igst')),
      total: parseFloat(row.children[9].children[0].value) || 0,
      basis: row.dataset.basis || 'rate', // which box the price was typed in
      // exact price per piece when it was worked out from a typed amount/total (keeps totals exact)
      rateExact: row.dataset.rateExact ? parseFloat(row.dataset.rateExact) : undefined,
      // picked from stock: saving takes it out of stock
      itemId: row.dataset.itemId || undefined,
      // billed by the pack: "1 Can" (each one is perUnit of the item's unit)
      unitLabel: row.dataset.unitLabel || undefined,
      perUnit: row.dataset.perUnit ? Number(row.dataset.perUnit) : undefined,
      // a hose assembly: every part goes out of stock
      assembly: row.dataset.assembly ? JSON.parse(row.dataset.assembly) : undefined,
    });
  });
  return items;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Opened inside the Credit Ledger app (react-native-webview): files go to the app, which shares them
const IN_APP = !!window.ReactNativeWebView;

/** Browser: downloads the PDF. Inside the app: hands it to the app's share menu (WhatsApp, etc.). */
async function deliverPdf(blob, fileName, dataUrl) {
  if (IN_APP) {
    window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'pdf', fileName, dataUrl: dataUrl || (await blobToDataUrl(blob)) })
    );
  } else {
    downloadBlob(blob, fileName);
  }
}

/** Covers the screen while the PDF is made and saved (the page briefly switches to the invoice layout). */
function showBusy(text) {
  const overlay = document.getElementById('busy-overlay');
  if (!overlay) return;
  document.getElementById('busy-text').textContent = text;
  overlay.style.display = 'flex';
}

function hideBusy() {
  const overlay = document.getElementById('busy-overlay');
  if (overlay) overlay.style.display = 'none';
}

const saveButtonLabel = () => (IN_APP ? '💾 Save & Share PDF' : '💾 Save & Download PDF');

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Makes the PDF of the invoice on screen (same look as before). */
async function renderInvoicePdf(customerName, fileName) {
  const invoiceBox = document.getElementById('invoice');

  // Hide action buttons and edit icons that shouldn't be in the PDF
  const elementsToHide = invoiceBox.querySelectorAll('.edit-icon, .date-actions, button, [class*="edit"], .pdf-hide');
  const hidden = [];
  elementsToHide.forEach((el) => {
    hidden.push([el, el.style.display]);
    el.style.display = 'none';
  });

  // Discount: shown in the PDF only when there is one
  const discountDisplayPdf = document.getElementById('discount-display-pdf');
  const hasDiscount = (readAmount(document.getElementById('discount-amount'))) > 0;
  if (discountDisplayPdf && hasDiscount) {
    discountDisplayPdf.style.display = 'inline';
  }
  if (!hasDiscount) {
    ['discount-row', 'after-discount-row'].forEach((id) => {
      const el = document.getElementById(id);
      hidden.push([el, el.style.display]);
      el.style.display = 'none';
    });
  }
  // The invoice layout (also on a phone); typing boxes print as plain figures
  showBusy('Making the PDF…');
  document.body.classList.add('pdf-rendering');

  // A clean "Billed To" box for the PDF instead of the form
  const originalBilledToSection = document.querySelectorAll('.boxed-section')[1];
  const pdfBilledToBox = document.createElement('div');
  pdfBilledToBox.className = 'boxed-section';
  const heading = document.createElement('h3');
  heading.textContent = 'Billed To';
  const nameP = document.createElement('p');
  nameP.style.cssText = 'margin: 0; font-weight: bold; font-size: 1.0em;';
  nameP.textContent = customerName;
  pdfBilledToBox.append(heading, nameP);
  ['customer-address1', 'customer-address2', 'customer-address3'].forEach((id, index) => {
    const value = document.getElementById(id).value.trim();
    if (!value) return;
    const line = document.createElement('p');
    line.style.cssText = `margin: 0; line-height: 1.4;${index === 0 ? ' margin-top: 4px;' : ''}`;
    line.textContent = value;
    pdfBilledToBox.appendChild(line);
  });
  const gstinValue = document.getElementById('customer-gstin').value.trim();
  if (gstinValue) {
    const gstinP = document.createElement('p');
    gstinP.style.cssText = 'margin: 0; font-weight: bold; margin-top: 8px;';
    gstinP.textContent = `GSTIN: ${gstinValue}`;
    pdfBilledToBox.appendChild(gstinP);
  }
  if (originalBilledToSection) {
    originalBilledToSection.parentNode.insertBefore(pdfBilledToBox, originalBilledToSection);
    originalBilledToSection.style.display = 'none';
  }

  // Item names as multi-line text for better wrapping in the PDF
  const itemReplacements = [];
  document.querySelectorAll('#item-body tr').forEach((row) => {
    const input = row.children[1] && row.children[1].querySelector('input[type="text"]');
    if (input) {
      const span = document.createElement('span');
      span.className = 'item-text-span';
      span.textContent = input.value;
      row.children[1].appendChild(span);
      input.style.display = 'none';
      itemReplacements.push({ input, span });
    }
  });

  // Rate / Amount / Total boxes print with Indian commas; the qty with its pack ("1 Can")
  const moneyReplacements = [];
  document.querySelectorAll('#item-body tr').forEach((row) => {
    const input = row.children[3] && row.children[3].querySelector('input');
    if (!input) return;
    const span = document.createElement('span');
    span.className = 'qty-text-span';
    span.textContent = `${input.value}${row.dataset.unitLabel ? ` ${row.dataset.unitLabel}` : ''}`;
    input.parentNode.appendChild(span);
    input.style.display = 'none';
    moneyReplacements.push({ input, span });
  });
  document.querySelectorAll('#item-body input.money-input').forEach((input) => {
    const span = document.createElement('span');
    span.className = 'money-text-span';
    span.textContent = formatIndian(parseFloat(input.value));
    input.parentNode.appendChild(span);
    input.style.display = 'none';
    moneyReplacements.push({ input, span });
  });

  try {
    return await html2pdf()
      .set({
        margin: [0, 0],
        filename: fileName,
        image: { type: 'jpeg', quality: 0.92 },
        // body.pdf-rendering (style.css) switches to the computer layout, so a PDF made on a phone
        // looks the same as one made on a computer
        html2canvas: { scale: 2, scrollY: 0, windowWidth: document.documentElement.clientWidth },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      })
      .from(invoiceBox)
      .outputPdf('blob');
  } finally {
    // Restore the screen
    document.body.classList.remove('pdf-rendering');
    hideBusy();
    if (discountDisplayPdf) discountDisplayPdf.style.display = 'none';
    pdfBilledToBox.remove();
    if (originalBilledToSection) originalBilledToSection.style.display = '';
    hidden.forEach(([el, display]) => (el.style.display = display));
    [...itemReplacements, ...moneyReplacements].forEach(({ input, span }) => {
      span.remove();
      input.style.display = '';
    });
  }
}

/** "Save & Download PDF": saves the invoice (and its ledger entries), then downloads the PDF. */
async function generatePDF() {
  if (isSaving) return;
  if (isDateEditing) saveDateEdit();

  const invoiceNo = document.getElementById('invoice-no').value.trim();
  const invoiceDate = document.getElementById('invoice-date').value;
  const customer = getSelectedCustomer();
  const grandTotal = readAmount(document.getElementById('grand-total'));
  const items = collectItems();

  if (!invoiceNo || !invoiceDate || !customer || !customer.name || grandTotal <= 0 || !items.length) {
    alert('Please fill in invoice number, date, customer name, and at least one item.');
    return;
  }

  const button = document.getElementById('save-pdf-btn');
  const setBusy = (busy, label) => {
    isSaving = busy;
    button.disabled = busy;
    button.textContent = label || saveButtonLabel();
  };
  setBusy(true, 'Checking...');

  try {
    // Invoice numbers must be unique
    const takenBy = await DB().findInvoiceIdByNo(invoiceNo, currentEditInvoiceId);
    if (takenBy) {
      alert(`Invoice number ${invoiceNo} is already used by another invoice. Tap "Refresh Invoice Data" for the next free number.`);
      return;
    }

    // A typed name that is already in the customer list: use that customer?
    if (!customer.id && !isEditingMode) {
      const existing = existingCustomerWithName(customer.name);
      if (existing && confirm(`"${existing.name}" is already in your customer list.\n\nOK = put this invoice on that customer's ledger\nCancel = add a new customer`)) {
        customer.id = existing.id;
        customer.name = existing.name;
      }
    }

    const paidNow = document.getElementById('paid-now').checked;
    if (isEditingMode && currentEditInvoice && currentEditInvoice.transactionId) {
      const status = await DB().ledgerStatus(currentEditInvoiceId);
      if (!status.creditExists &&
        !confirm(`This invoice's entry was deleted from ${status.customerName}'s ledger in the app.\n\nSave anyway and add it to the ledger again?`)) {
        return;
      }
    }

    setBusy(true, 'Making PDF...');
    const fileName = `${invoiceNo}_${customer.name}.pdf`.replace(/[\/\\:*?"<>|]+/g, '-');
    const pdfBlob = await renderInvoicePdf(customer.name, fileName);
    const pdfDataUrl = await blobToDataUrl(pdfBlob);

    const invoiceData = {
      invoiceNo,
      invoiceDate,
      customer: {
        id: customer.id,
        name: customer.name,
        address1: document.getElementById('customer-address1').value,
        address2: document.getElementById('customer-address2').value,
        address3: document.getElementById('customer-address3').value,
        gstin: document.getElementById('customer-gstin').value,
        pricesIncludeGst: document.getElementById('gst-included').checked,
      },
      items,
      amountBeforeTax: readAmount(document.getElementById('amount-total')),
      discountType: document.getElementById('discount-type').value,
      discountValue: parseFloat(document.getElementById('discount-value').value) || 0,
      discountAmount: readAmount(document.getElementById('discount-amount')),
      amountAfterDiscount: readAmount(document.getElementById('amount-after-discount')),
      cgst: readAmount(document.getElementById('cgst-total')),
      sgst: readAmount(document.getElementById('sgst-total')),
      igst: readAmount(document.getElementById('igst-total')),
      totalTax: readAmount(document.getElementById('tax-total')),
      totalAfterTax: grandTotal,
      amountInWords: document.getElementById('amount-words').textContent,
      isInterState: isInterStateSale(),
    };

    setBusy(true, 'Saving...');
    showBusy('Saving…');
    let result;
    try {
      result = await DB().saveInvoice(invoiceData, {
        editingId: currentEditInvoiceId,
        paidNow,
        pdf: { dataUrl: pdfDataUrl, name: fileName },
      });
      hideBusy();
    } catch (error) {
      hideBusy();
      console.error('Save error:', error);
      if (error && error.code === 'save-timeout') {
        alert(error.message);
        await deliverPdf(pdfBlob, fileName, pdfDataUrl);
        return;
      }
      if (confirm(`The invoice was NOT saved:\n${friendlyError(error)}\n\n${IN_APP ? 'Share' : 'Download'} the PDF anyway?`)) {
        await deliverPdf(pdfBlob, fileName, pdfDataUrl);
      }
      return;
    }

    window.dispatchEvent(new CustomEvent('invoice-saved', { detail: { ...result, invoiceNo, fileName } }));
    loadStockItems(); // stock left after this invoice

    let message = `Invoice ${invoiceNo} ${isEditingMode ? 'updated' : 'saved'}${IN_APP ? '.' : ' and PDF downloaded.'}`;
    if (result.inLedger) {
      // A linked billing name's bill is in its main account's ledger
      const ledgerName = result.ledgerCustomerName || customer.name;
      message += paidNow
        ? `\n\nAdded to ${ledgerName}'s ledger as paid: balance unchanged.`
        : `\n\nAdded to ${ledgerName}'s ledger: ${formatRupees(grandTotal)} to collect.`;
      if (!result.pdfStored) message += '\n(The PDF was too large to attach to the ledger entry.)';
    } else {
      message += '\n\n(Old invoice from the previous website: not part of the app ledger.)';
    }
    if (IN_APP) message += '\n\nTap OK to share the PDF.';

    if (!IN_APP) downloadBlob(pdfBlob, fileName);
    else {
      // Inside the app: share after the message is closed, so the share menu is not hidden behind it
      setTimeout(() => deliverPdf(pdfBlob, fileName, pdfDataUrl), 0);
    }

    if (isEditingMode) {
      alert(message);
      setTimeout(() => {
        if (confirm('Invoice updated! Do you want to create a new invoice?')) resetToNewInvoice();
      }, 300);
    } else {
      alert(message);
      // Ready for the next invoice: same customer, empty items, next number
      document.getElementById('item-body').innerHTML = '';
      addItem();
      document.getElementById('discount-value').value = 0;
      document.getElementById('paid-now').checked = false;
      // The billed customer is now an invoice customer (a new one is added to the list)
      await loadCustomers();
      if (result.customerId && ensureCustomerOption(result.customerId)) {
        document.getElementById('customer-dropdown').value = result.customerId;
        document.getElementById('customer-name').style.display = 'none';
        updateOCRVisibility();
      }
      recalculate();
      await fetchInvoiceData();
    }
  } catch (error) {
    console.error('Invoice error:', error);
    alert('Something went wrong: ' + friendlyError(error));
  } finally {
    setBusy(false);
  }
}

// ============ OLD INVOICES ============

function toggleLoadInvoice() {
  const section = document.getElementById('load-invoice-section');
  if (section.style.display === 'none') {
    section.style.display = 'block';
    loadInvoiceNumbers();
  } else {
    section.style.display = 'none';
  }
}

async function loadInvoiceNumbers() {
  const dropdown = document.getElementById('old-invoice-dropdown');
  const status = document.getElementById('load-invoice-status');

  try {
    status.textContent = 'Loading invoices...';
    status.className = 'loading';

    const invoices = await DB().listInvoices();
    const selected = dropdown.value;
    dropdown.innerHTML = '<option value="">-- Select Invoice --</option>';
    invoices.forEach((inv) => {
      const option = document.createElement('option');
      option.value = inv.id;
      const [y, m, d] = inv.invoiceDate.split('-');
      option.textContent = `Invoice #${inv.invoiceNo} - ${inv.customerName} (${d}-${m}-${y}) ${formatRupees(inv.totalAfterTax)}`;
      option.dataset.invoiceNo = inv.invoiceNo;
      dropdown.appendChild(option);
    });
    if (selected && invoices.some((inv) => inv.id === selected)) dropdown.value = selected;

    status.textContent = `${invoices.length} invoices loaded`;
    status.className = 'success';
    setTimeout(() => (status.textContent = ''), 3000);
  } catch (error) {
    console.error('Error loading invoices:', error);
    status.textContent = 'Error loading invoices: ' + friendlyError(error);
    status.className = 'error';
  }
}

function setCustomerLocked(locked) {
  document.getElementById('customer-dropdown').disabled = locked;
  document.getElementById('customer-search').disabled = locked;
  document.getElementById('customer-name').readOnly = locked;
  ['customer-address1', 'customer-address2', 'customer-address3', 'customer-gstin'].forEach((id) => {
    document.getElementById(id).readOnly = locked;
  });
  const saveCustomerBtn = document.getElementById('save-customer-btn');
  if (saveCustomerBtn) {
    saveCustomerBtn.disabled = locked;
    saveCustomerBtn.style.opacity = locked ? '0.5' : '1';
    saveCustomerBtn.title = locked
      ? 'Cannot save customer details while editing an invoice. Customer information is stored with the invoice.'
      : 'Save customer details for future invoices';
  }
}

function setPaidNowState(checked, enabled, hint) {
  const box = document.getElementById('paid-now');
  box.checked = checked;
  box.disabled = !enabled;
  document.getElementById('paid-now-hint').textContent =
    hint || "Ticked: the payment is recorded too, so the customer's balance does not go up.";
}

async function loadSelectedInvoice() {
  const dropdown = document.getElementById('old-invoice-dropdown');
  const status = document.getElementById('load-invoice-status');
  const invoiceId = dropdown.value;

  if (!invoiceId) {
    alert('Please select an invoice');
    return;
  }

  try {
    status.textContent = 'Loading invoice data...';
    status.className = 'loading';

    const invoice = await DB().getInvoice(invoiceId);
    isEditingMode = true;
    currentEditInvoiceId = invoiceId;
    currentEditInvoice = invoice;

    const invoiceNoInput = document.getElementById('invoice-no');
    invoiceNoInput.value = invoice.invoiceNo;
    invoiceNoInput.readOnly = true;
    setInvoiceDate(invoice.invoiceDate);

    // Customer as printed on this invoice
    const customerDropdown = document.getElementById('customer-dropdown');
    const nameInput = document.getElementById('customer-name');
    if (invoice.customerId && ensureCustomerOption(invoice.customerId)) {
      customerDropdown.value = invoice.customerId;
      nameInput.style.display = 'none';
    } else {
      customerDropdown.value = 'new';
      nameInput.style.display = 'block';
      nameInput.value = invoice.customerName || '';
    }
    document.getElementById('customer-address1').value = invoice.customerAddress1 || '';
    document.getElementById('customer-address2').value = invoice.customerAddress2 || '';
    document.getElementById('customer-address3').value = invoice.customerAddress3 || '';
    document.getElementById('customer-gstin').value = invoice.customerGstin || '';
    setCustomerLocked(true);
    updateOCRVisibility();

    document.getElementById('discount-type').value = invoice.discountType === 'percent' ? 'percent' : 'fixed';
    document.getElementById('discount-value').value = invoice.discountValue || 0;

    document.getElementById('item-body').innerHTML = '';
    (invoice.items || []).forEach((item) => addItem(item));
    if (!(invoice.items || []).length) addItem();
    updateSerialNumbers();
    recalculate();
    updateTaxColumns();

    if (invoice.transactionId) setPaidNowState(!!invoice.paidNow, true);
    else setPaidNowState(false, false, 'Old invoice from the previous website: not part of the app ledger.');

    toggleLoadInvoice();
    alert(`Invoice #${invoice.invoiceNo} loaded successfully! You can now edit and save it.`);

    setStatus(document.getElementById('invoice-no-status'), 'Editing existing invoice', 'warning pdf-hide');
    document.getElementById('delete-current-invoice-btn').style.display = 'inline-block';
  } catch (error) {
    console.error('Error loading invoice:', error);
    status.textContent = 'Error: ' + friendlyError(error);
    status.className = 'error';
    alert('Failed to load invoice: ' + friendlyError(error));
  }
}

// Clear form and reset to new invoice mode
function resetToNewInvoice() {
  isEditingMode = false;
  currentEditInvoiceId = null;
  currentEditInvoice = null;
  document.getElementById('invoice-no').readOnly = false;
  document.getElementById('delete-current-invoice-btn').style.display = 'none';
  setCustomerLocked(false);
  setPaidNowState(false, true);

  // Clear customer
  document.getElementById('customer-search').value = '';
  renderCustomerOptions();
  document.getElementById('customer-dropdown').value = '';
  document.getElementById('customer-name').value = '';
  selectCustomer();

  // Clear items
  document.getElementById('item-body').innerHTML = '';
  addItem();

  // Reset discount
  document.getElementById('discount-type').value = 'percent';
  document.getElementById('discount-value').value = 0;

  recalculate();
  fetchInvoiceData();
}

async function performInvoiceDeletion(invoiceId, invoiceNo) {
  if (!invoiceId) {
    alert('Please select or specify an invoice to delete.');
    return false;
  }

  let status;
  try {
    status = await DB().ledgerStatus(invoiceId);
  } catch (error) {
    alert('Error deleting invoice: ' + friendlyError(error));
    return false;
  }

  let message = `Are you sure you want to delete Invoice #${invoiceNo}?`;
  if (status.creditExists) {
    message += `\n\nThis also removes its ${formatRupees(status.creditAmount)} entry${status.paymentExists ? ' and its "Paid now" payment' : ''} from ${status.customerName}'s ledger in the Credit Ledger app.`;
  }
  if (status.otherPayments > 0) {
    message += `\n\n${status.otherPayments} payment(s) recorded in the app for this invoice will stay in the ledger (as advance).`;
  }
  message += '\n\nIt stays in the Recycle Bin of the Credit Ledger app (menu → Recycle Bin) for 30 days and can be restored from there.';
  if (!confirm(message)) return false;

  try {
    await DB().deleteInvoice(invoiceId);
    alert(`Invoice #${invoiceNo} was deleted. It is in the app's Recycle Bin for 30 days.`);
    if (currentEditInvoiceId === invoiceId) resetToNewInvoice();
    else if (!isEditingMode) await fetchInvoiceData();
    await loadInvoiceNumbers();
    return true;
  } catch (error) {
    console.error('Error deleting invoice:', error);
    alert('Error deleting invoice: ' + friendlyError(error));
    return false;
  }
}

// Delete invoice selected in the "Load Existing Invoice" dropdown
async function deleteSelectedInvoice() {
  const dropdown = document.getElementById('old-invoice-dropdown');
  const invoiceId = dropdown.value;
  if (!invoiceId) {
    alert('Please select an invoice from the dropdown list to delete.');
    return;
  }
  const invoiceNo = dropdown.options[dropdown.selectedIndex].dataset.invoiceNo || '';
  const status = document.getElementById('load-invoice-status');
  const success = await performInvoiceDeletion(invoiceId, invoiceNo);
  if (success) {
    status.textContent = `Invoice #${invoiceNo} deleted successfully.`;
    status.className = 'success';
    setTimeout(() => (status.textContent = ''), 3000);
  }
}

// Delete invoice currently loaded in the editor
async function deleteCurrentLoadedInvoice() {
  if (!currentEditInvoiceId) {
    alert('No invoice is currently loaded.');
    return;
  }
  await performInvoiceDeletion(currentEditInvoiceId, currentEditInvoice ? currentEditInvoice.invoiceNo : '');
}
