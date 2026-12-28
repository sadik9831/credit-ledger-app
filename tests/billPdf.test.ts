/// <reference types="node" />
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  billAddsUp, billLineForItem, groupPdfLines, matchStockItem, newItemFromBill, parseBillText,
  type RawPdfItem,
} from '../src/utils/billPdf';
import { purchaseBillFigures } from '../src/utils/stock';

// Separate OCR boxes, including a split "15" and "L", an omitted dash and a doubled dash.
const rows = [
  ['Wheat Flour (Aata)', '50 kg', '1101', 2, 'Bag', 2450],
  ['Basmati Rice', '25 kg', '1006', 4, 'Bag', 1750],
  ['Refined Sunflower Oil', '15 L', '1512', 3, 'Tin', 2650],
  ['Sugar', '50 kg', '1701', 2, 'Bag', 2350],
  ['Tea Powder', '1 kg', '0902', 5, 'Pack', 550],
  ['Toor Dal', '10 kg', '0713', 3, 'Bag', 1200],
] as const;

function quote(withHeader: boolean) {
  const items: RawPdfItem[] = [];
  function row(index: number, ...cells: [number, string][]) {
    for (const [x, s] of cells) items.push({ s, x, y: -index * 52, w: s.length * 12, h: 24 });
  }
  row(0, [1080, 'Bill No.:'], [1250, 'QT-2026-0045']);
  row(1, [1080, 'Date:'], [1250, '28-Dec-2026']);
  if (withHeader) row(2, [75, '#'], [150, 'Item Description'], [650, 'HSN Code'], [850, 'Qty'],
    [985, 'Unit'], [1140, 'Rate'], [1330, 'Amount']);
  rows.forEach(([name, size, hsn, qty, unit, rate], i) => {
    const description: [number, string][] = i === 2 ? [[150, name], [450, '15'], [500, 'L']]
      : i === 4 ? [[150, name + ' —- 1kg']] : [[150, name], [430, size]];
    row(i + 3, [74, withHeader && i === 4 ? 'LS' : String(i + 1)], ...description, [690, hsn], [878, String(qty)], [990, unit],
      [1130, rate.toLocaleString('en-IN') + '.00'], [1370, (qty * rate).toLocaleString('en-IN') + '.00']);
  });
  row(9, [893, 'Sub Total'], [1350, '30,900.00']);
  row(10, [893, 'GST (5%)'], [1350, '1,545.00']);
  row(11, [893, 'Grand Total'], [1350, '32,445.00']);
  return parseBillText(groupPdfLines([{ page: 1, items }]));
}

for (const withHeader of [true, false]) {
  test('quotation keeps sizes and purchase units ' + (withHeader ? 'with headings' : 'when headings are unreadable'), () => {
    const bill = quote(withHeader);
    assert.equal(bill.billNo, 'QT-2026-0045');
    assert.equal(bill.date?.getDate(), 28);
    assert.deepEqual(bill.items.map((l) => [l.name, l.qty, l.unit, l.rate, l.amount]),
      rows.map(([name, size, , qty, unit, rate]) => [name + ' – ' + size, qty, unit.toLowerCase(), rate, qty * rate]));
    assert.deepEqual([bill.subtotal, bill.gstRate, bill.tax, bill.total], [30900, 5, 1545, 32445]);
    assert.ok(billAddsUp(bill));
    const cards = bill.items.map((l) => newItemFromBill(l, bill.gstRate));
    if (withHeader) assert.deepEqual(cards.map((item) => item.hsn), rows.map((r) => r[2]));
    assert.deepEqual(cards.map((item) => item.unit), ['bag', 'bag', 'tin', 'bag', 'pack', 'bag']);
    const stock = new Map(cards.map((c) => [c.name, c]));
    const lines = bill.items.map((l, i) => {
      const { qty, rate, unitChoice } = billLineForItem(l, cards[i]);
      return { key: l.name, itemId: l.name, qty: String(qty), rate: String(rate), unitChoice };
    });
    const saved = purchaseBillFigures(lines, stock, bill.gstRate!, false);
    assert.deepEqual(saved.lines.map((l) => l.qty), [2, 4, 3, 2, 5, 3]);
    assert.equal(saved.total, 32445);
  });
}

test('do not auto-match tins to loose litres or different pack sizes', () => {
  const oil = quote(true).items[2];
  assert.equal(matchStockItem(oil.name, [
    { id: 'loose', name: oil.name, unit: 'l' },
    { id: 'other', name: 'Refined Sunflower Oil 5 L', unit: 'tin' },
  ], oil.unit), undefined);
});

test('a loose weight quantity stays out of the product name', () => {
  const items = ['68 Oil', '10', 'kg', '120', '1,200'].map((s, i) => ({ s, x: i * 150, y: 1, w: 60, h: 12 }));
  const [line] = parseBillText(groupPdfLines([{ page: 1, items }])).items;
  assert.deepEqual([line.name, line.qty, line.unit, line.rate], ['68 Oil', 10, 'kg', 120]);
});
