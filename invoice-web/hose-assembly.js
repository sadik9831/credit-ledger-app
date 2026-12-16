/*
 * Hose assembly (same as the app's): a hose cut to length with a fitting on each end (the shop's
 * fittings include their ferrule). On the invoice it is one row ("Hose assembly 1/2" R2 × 4 ft");
 * saving takes the hose and the fittings out of stock (firebase-data.js, stageInvoiceStock).
 * The length is typed in feet (the usual), inches or metres. Loaded before script.js; uses its
 * allStockItems, addItem, recalculate and formatIndian when the window is used.
 */

const FT_PER_M = 1 / 0.3048;
const ASM_UNITS = { ft: 'feet', in: 'inches', m: 'metres' };

// The row being changed (null = a new row), and whether the price / name were typed
let asmRow = null;
let asmPriceTyped = false;
let asmNameTyped = false;

const asmEl = (id) => document.getElementById(id);
const asmRound2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const asmRound3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const gstInsideNow = () => !!(asmEl('gst-included') && asmEl('gst-included').checked);

/** A length in feet: 18 in → 1.5, 1 m → 3.281. */
const asmToFeet = (length, unit) => (unit === 'in' ? length / 12 : unit === 'm' ? length * FT_PER_M : length);

// ---------------------------------------------------------------------------------------------
// Sizes and types from names ("Hose 1/2" R2", "HYD HOSE 1/2 2SN")
// ---------------------------------------------------------------------------------------------

function asmSizeOf(item) {
  for (const text of [item.size, item.name]) {
    const t = String(text || '');
    const mixed = t.match(/(?:^|[^\d/])(\d)\s*[.\- ]\s*(\d\/\d{1,2})(?!\d)/);
    if (mixed) return `${mixed[1]}-${mixed[2]}`;
    const frac = t.match(/(?:^|[^\d/.])(\d\/\d{1,2})(?![\d/])/);
    if (frac) return frac[1];
    const whole = t.match(/(?:^|[^\d/.])(\d)\s*(?:"|''|inch\b|in\b)/i);
    if (whole) return whole[1];
  }
  return '';
}

function asmTypeOf(item) {
  const m = `${item.name || ''} ${item.size || ''}`.match(/(?:^|[^A-Z0-9])(R\d{1,2}(?:AT)?|[1-4]S[NHPCT])(?![A-Z0-9])/i);
  return m ? m[1].toUpperCase() : '';
}

const asmIsHose = (item) => !item.isService && ['hose', 'hoses'].includes(String(item.group || '').trim().toLowerCase());
const asmHoses = () => allStockItems.filter(asmIsHose);

/**
 * The card price per the item's own unit, as the price box takes it: with GST inside when "prices
 * include GST" is ticked, else before GST (an MRP item's price has its GST taken out, as stockRateFor).
 */
function asmCardPrice(item, gstInside) {
  const pack = item.sellInPack && item.packName && item.packQty > 0 ? item.packQty : 1;
  const price = (Number(item.sellPrice) || 0) / pack;
  return item.priceIncludesGst && !gstInside ? price / 1.18 : price;
}

const asmItem = (id) => (id ? allStockItems.find((i) => i.id === id) : undefined);

/** The hose's length in its own unit: metres for a hose counted in metres, else feet. */
function asmHoseQty(hose, length, unit) {
  if (hose.unit === 'm') return asmRound3(unit === 'm' ? length : asmToFeet(length, unit) / FT_PER_M);
  return asmRound3(asmToFeet(length, unit));
}

/** What one assembly takes out of stock (the same fitting on both ends: one part × 2). */
function asmParts(hose, length, unit, fittingIds) {
  const parts = [{ itemId: hose.id, name: hose.name, qty: asmHoseQty(hose, length, unit), role: 'hose' }];
  fittingIds.forEach((id) => {
    const item = asmItem(id);
    if (!item) return;
    const same = parts.find((p) => p.itemId === item.id && p.role === 'fitting');
    if (same) same.qty += 1;
    else parts.push({ itemId: item.id, name: item.name, qty: 1, role: 'fitting' });
  });
  return parts;
}

function asmSuggestedPrice(assembly, gstInside) {
  const parts = assembly.parts.reduce((sum, p) => {
    const item = asmItem(p.itemId);
    return sum + (item ? p.qty * asmCardPrice(item, gstInside) : 0);
  }, 0);
  return Math.round(parts + (Number(assembly.charge) || 0));
}

const asmLengthText = (length, unit) => `${asmRound2(length)} ${unit || 'ft'}`;

/** A saved assembly's length as typed ("18 in"; older bills: "4 ft"). */
const asmSavedLengthText = (a) =>
  a.unit && a.unit !== 'ft' && Number(a.length) > 0 ? asmLengthText(a.length, a.unit) : asmLengthText(a.lengthFt, 'ft');

function asmName(hose, length, unit) {
  const label = [asmSizeOf(hose) && `${asmSizeOf(hose)}"`, asmTypeOf(hose)].filter(Boolean).join(' ');
  return `Hose assembly ${label ? `${label} ` : ''}× ${asmLengthText(length, unit)}`;
}

function asmSummary(assembly) {
  const bits = assembly.parts.map((p) =>
    p.role === 'hose' ? `${p.name} ${asmSavedLengthText(assembly)}` : `${p.qty > 1 ? `${p.qty} × ` : ''}${p.name}`
  );
  if (Number(assembly.charge) > 0) bits.push(`₹${asmRound2(assembly.charge)} crimping`);
  return bits.join(' · ');
}

function asmReadRow(row) {
  try {
    const a = JSON.parse(row.dataset.assembly || 'null');
    return a && Array.isArray(a.parts) && a.parts.length ? a : null;
  } catch (error) {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// On the invoice
// ---------------------------------------------------------------------------------------------

/** "🔧 Add hose assembly" shows when there are hoses in stock. */
function showAssemblyButton() {
  const button = asmEl('add-assembly-btn');
  if (button) button.style.display = asmHoses().length ? 'block' : 'none';
}

/** "🔧 Hose 4 ft · 2 × JIC … · Change" under an assembly row's name (not in the PDF). */
function showAssemblyNote(row) {
  const note = row.querySelector('.assembly-note');
  if (!note) return;
  const assembly = asmReadRow(row);
  if (!assembly) {
    note.textContent = '';
    note.style.display = 'none';
    delete note.dataset.shown;
    return;
  }
  const count = parseFloat(row.children[3].children[0].value) || 0;
  const short = assembly.parts.filter((p) => {
    const item = asmItem(p.itemId);
    return item && !isEditingMode && p.qty * count > item.stock;
  });
  const summary = `🔧 ${asmSummary(assembly)}`;
  const shortText = short.length ? `📦 Not enough in stock: ${short.map((p) => p.name).join(', ')} (you can still sell)` : '';
  // Drawn again only when it changes (recalculate calls this often; a tap on "Change" must not be lost)
  const shown = `${summary}\n${shortText}`;
  if (note.dataset.shown === shown) return;
  note.dataset.shown = shown;
  note.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = summary;
  note.appendChild(text);
  if (shortText) {
    const warn = document.createElement('span');
    warn.className = 'assembly-short';
    warn.textContent = shortText;
    note.appendChild(warn);
  }
  const change = document.createElement('button');
  change.type = 'button';
  change.className = 'assembly-change';
  change.textContent = 'Change the assembly';
  change.addEventListener('click', () => openAssembly(row));
  note.appendChild(change);
  note.style.display = 'block';
}

/** A row's assembly priced from the cards follows "prices include GST" (a typed price stays). */
function repriceAssemblyRow(row, gstInside) {
  const assembly = asmReadRow(row);
  if (!assembly || !row.dataset.autoRate || row.dataset.basis !== 'rate') return;
  const current = parseFloat(row.dataset.rateExact || row.children[4].children[0].value) || 0;
  if (Math.abs(current - parseFloat(row.dataset.autoRate)) > 0.0001) return;
  const price = asmSuggestedPrice(assembly, gstInside);
  setAssemblyRowRate(row, gstInside ? price / 1.18 : price, true);
}

function setAssemblyRowRate(row, rate, fromCards) {
  const rateInput = row.children[4].children[0];
  rateInput.value = (Math.round(rate * 100) / 100).toFixed(2);
  row.dataset.basis = 'rate';
  row.dataset.rateExact = String(rate);
  if (fromCards) row.dataset.autoRate = String(rate);
  else delete row.dataset.autoRate;
  recalculate();
}

// ---------------------------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------------------------

function asmOption(select, value, text) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = text;
  select.appendChild(option);
}

const asmStockText = (item) => `${formatItemStock(item)} left${item.sellPrice > 0 ? ` · ₹${asmRound2(asmCardPrice(item, gstInsideNow()))}/${UNIT_SHORT[item.unit] || item.unit}` : ''}`;

/** Fills a fitting list (anything but hoses and services): this hose's size first; keeps the chosen one. */
function asmFillFittings(select, hose, chosen) {
  const size = hose ? asmSizeOf(hose) : '';
  const list = allStockItems
    .filter((i) => !i.isService && !asmIsHose(i))
    .sort((a, b) => {
      const sa = size && asmSizeOf(a) === size ? 0 : 1;
      const sb = size && asmSizeOf(b) === size ? 0 : 1;
      const fa = String(a.group).toLowerCase() === 'fittings' ? 0 : 1;
      const fb = String(b.group).toLowerCase() === 'fittings' ? 0 : 1;
      return sa - sb || fa - fb || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
    });
  select.innerHTML = '';
  asmOption(select, '', 'No fitting');
  list.forEach((item) => asmOption(select, item.id, `${item.name} (${asmStockText(item)})`));
  select.value = chosen && list.some((i) => i.id === chosen) ? chosen : '';
}

function asmFittingIds() {
  const a = asmEl('asm-fitA').value || undefined;
  return asmEl('asm-same').checked ? [a, a] : [a, asmEl('asm-fitB').value || undefined];
}

/** The assembly as the window shows it now (null until a hose and length are given). */
function asmCurrent() {
  const hose = asmItem(asmEl('asm-hose').value);
  const length = parseFloat(asmEl('asm-length').value);
  const unit = asmEl('asm-unit').value || 'ft';
  if (!hose || !(length > 0)) return null;
  const charge = Math.max(0, parseFloat(asmEl('asm-charge').value) || 0);
  return {
    hose,
    length,
    unit,
    assembly: {
      lengthFt: asmRound2(asmToFeet(length, unit)),
      ...(unit !== 'ft' ? { length: asmRound2(length), unit } : {}),
      parts: asmParts(hose, length, unit, asmFittingIds()),
      ...(charge > 0 ? { charge: asmRound2(charge) } : {}),
    },
  };
}

/** Price, name and "what goes out of stock" follow the choices. */
function updateAssembly() {
  const current = asmCurrent();
  const inside = gstInsideNow();
  const count = parseFloat(asmEl('asm-count').value) || 0;
  const unit = asmEl('asm-unit').value || 'ft';
  asmEl('asm-length').placeholder = unit === 'in' ? 'e.g. 18' : unit === 'm' ? 'e.g. 1.5' : 'e.g. 4 or 2.5';
  const suggested = current ? asmSuggestedPrice(current.assembly, inside) : 0;
  if (!asmPriceTyped) asmEl('asm-price').value = suggested ? String(suggested) : '';
  if (!asmNameTyped) asmEl('asm-name').value = current ? asmName(current.hose, current.length, current.unit) : '';
  const hint = asmEl('asm-price-hint');
  hint.innerHTML = '';
  if (suggested) {
    hint.append(`From the card prices: ₹${formatIndian(suggested).replace(/\.00$/, '')}`);
    if (asmPriceTyped && parseFloat(asmEl('asm-price').value) !== suggested) {
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'asm-use';
      use.textContent = `↺ Use ₹${suggested}`;
      use.addEventListener('click', () => {
        asmPriceTyped = false;
        updateAssembly();
      });
      hint.append(' ', use);
    }
  }
  const box = asmEl('asm-parts');
  box.innerHTML = '';
  if (!current || !(count > 0)) {
    box.style.display = 'none';
    return;
  }
  const head = document.createElement('strong');
  head.textContent = `Out of stock for ${count} assembl${count === 1 ? 'y' : 'ies'}:`;
  box.appendChild(head);
  let anyShort = false;
  current.assembly.parts.forEach((p) => {
    const item = asmItem(p.itemId);
    const need = asmRound3(p.qty * count);
    const short = item && need > item.stock;
    anyShort = anyShort || short;
    const line = document.createElement('div');
    line.className = short ? 'short' : '';
    line.textContent = `• ${p.name}: ${formatStockQty(need, item && item.unit)}${item ? ` (${formatItemStock(item)} left)` : ''}`;
    box.appendChild(line);
  });
  if (anyShort) {
    const warn = document.createElement('div');
    warn.className = 'short';
    warn.textContent = 'Less in stock than this needs: it will show CHECK until you count it.';
    box.appendChild(warn);
  }
  box.style.display = 'block';
}

function onAssemblyHoseChange() {
  const hose = asmItem(asmEl('asm-hose').value);
  // Fittings of this hose's size go to the top of the lists
  ['asm-fitA', 'asm-fitB'].forEach((id) => asmFillFittings(asmEl(id), hose, asmEl(id).value));
  updateAssembly();
}

function onAssemblySameChange() {
  const same = asmEl('asm-same').checked;
  // End B starts as a copy of End A
  if (!same) asmEl('asm-fitB').value = asmEl('asm-fitA').value;
  asmEl('asm-endB').style.display = same ? 'none' : 'block';
  asmEl('asm-endA-label').textContent = same ? 'Both ends' : 'End A';
  updateAssembly();
}

function onAssemblyPriceInput() {
  asmPriceTyped = true;
  updateAssembly();
}

function onAssemblyNameInput() {
  asmNameTyped = true;
}

/** Opens the window: a new assembly, or the one on `row`. */
function openAssembly(row) {
  asmRow = row || null;
  const saved = row ? asmReadRow(row) : null;
  const hoses = asmHoses();
  const select = asmEl('asm-hose');
  select.innerHTML = '';
  asmOption(select, '', hoses.length ? 'Choose the hose' : 'No hoses in stock (Hose group)');
  hoses.forEach((h) => asmOption(select, h.id, `${h.name} (${asmStockText(h)})`));
  const savedHose = saved && saved.parts.find((p) => p.role === 'hose');
  select.value = savedHose && hoses.some((h) => h.id === savedHose.itemId) ? savedHose.itemId : '';

  // The length as it was typed (older bills: feet)
  const savedUnit = saved && saved.unit && saved.unit !== 'ft' && Number(saved.length) > 0 ? saved.unit : 'ft';
  asmEl('asm-unit').value = savedUnit;
  asmEl('asm-length').value = saved ? String(savedUnit === 'ft' ? saved.lengthFt : saved.length) : '';

  // Fittings from the saved parts: one part × 2 = the same on both ends
  const fit = saved ? saved.parts.filter((p) => p.role === 'fitting').flatMap((p) => Array(Math.max(1, Math.round(p.qty))).fill(p.itemId)) : [];
  const hose = asmItem(select.value);
  asmFillFittings(asmEl('asm-fitA'), hose, fit[0]);
  asmFillFittings(asmEl('asm-fitB'), hose, fit[1]);
  const same = !saved || fit[0] === fit[1];
  asmEl('asm-same').checked = same;
  asmEl('asm-endB').style.display = same ? 'none' : 'block';
  asmEl('asm-endA-label').textContent = same ? 'Both ends' : 'End A';

  const crimp = allStockItems.find((i) => i.isService && /crimp/i.test(i.name) && i.sellPrice > 0);
  asmEl('asm-charge').value = saved ? (saved.charge ? String(saved.charge) : '') : crimp ? String(crimp.sellPrice) : '';
  const inside = gstInsideNow();
  asmEl('asm-price-label').textContent = `Price of one ₹ ${inside ? '(GST inside)' : '(before GST)'}`;
  if (row) {
    asmEl('asm-count').value = row.children[3].children[0].value || '1';
    const rate = parseFloat(row.dataset.rateExact || row.children[4].children[0].value) || 0;
    const price = asmRound2(inside ? rate * 1.18 : rate);
    asmEl('asm-price').value = String(price);
    asmEl('asm-name').value = row.children[1].children[0].value;
    asmPriceTyped = !saved || price !== asmSuggestedPrice(saved, inside);
    const length = parseFloat(asmEl('asm-length').value);
    asmNameTyped = !saved || !hose || asmEl('asm-name').value !== asmName(hose, length, savedUnit);
  } else {
    asmEl('asm-count').value = '1';
    asmEl('asm-price').value = '';
    asmEl('asm-name').value = '';
    asmPriceTyped = false;
    asmNameTyped = false;
  }
  asmEl('asm-done').textContent = row ? 'Save changes' : 'Add to bill';
  asmEl('assembly-overlay').style.display = 'flex';
  updateAssembly();
}

function closeAssembly() {
  asmEl('assembly-overlay').style.display = 'none';
  asmRow = null;
}

/** "Add to bill": a new row (or the empty last row), or the row it came from. */
function doneAssembly() {
  const current = asmCurrent();
  const count = parseFloat(asmEl('asm-count').value);
  const price = parseFloat(asmEl('asm-price').value);
  if (!asmItem(asmEl('asm-hose').value)) return alert('Choose the hose.');
  if (!current) return alert(`Type the hose length in ${ASM_UNITS[asmEl('asm-unit').value] || 'feet'}, e.g. 4 (feet), 18 (inches) or 1.5 (metres).`);
  if (!(count > 0)) return alert('Type how many assemblies, e.g. 1.');
  if (!(price > 0)) return alert('Type the price of one assembly.');
  const inside = gstInsideNow();
  const name = asmEl('asm-name').value.trim() || asmName(current.hose, current.length, current.unit);
  let row = asmRow;
  if (!row) {
    const rows = document.querySelectorAll('#item-body tr');
    const last = rows[rows.length - 1];
    const lastEmpty = last && !last.children[1].children[0].value.trim() && !(parseFloat(last.children[4].children[0].value) > 0);
    if (lastEmpty) row = last;
    else {
      addItem();
      const all = document.querySelectorAll('#item-body tr');
      row = all[all.length - 1];
    }
  }
  row.children[1].children[0].value = name;
  row.children[3].children[0].value = String(count);
  delete row.dataset.itemId;
  delete row.dataset.perUnit;
  delete row.dataset.unitLabel;
  row.dataset.assembly = JSON.stringify(current.assembly);
  showQtyUnit(row);
  closeAssembly();
  setAssemblyRowRate(row, inside ? price / 1.18 : price, price === asmSuggestedPrice(current.assembly, inside));
  showStockNote(row);
  showAssemblyNote(row);
}
