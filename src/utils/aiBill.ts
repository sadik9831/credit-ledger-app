/**
 * Reading a vendor's bill with AI (Google Gemini through Firebase AI Logic, free plan): a PDF or a
 * photo of a bill → the same ParsedBill the PDF reader gives, so the same check screen is used.
 * Pure part: the instructions, the answer's shape and turning the answer into a ParsedBill. The
 * call itself is in aiModel.ts (phone) / aiModel.web.ts (website build).
 */
import { round2, round3 } from './stock';
import { unitFromWord, type ParsedBill, type ParsedBillItem } from './billPdf';

/** Gemini models on the free plan, best first */
export const AI_MODELS = ['gemini-3.6-flash', 'gemini-flash-latest'];

export const BILL_PROMPT = `You read one purchase bill, tax invoice, estimate or quotation that a vendor gave to a hydraulic hose and spare parts shop in India. Return what is printed on it as JSON.

Rules:
- items: only the goods / service lines. Leave out total, sub total, CGST, SGST, IGST, round off, discount and "amount in words" rows.
- name: the item name exactly as printed (keep sizes and numbers such as "68 Oil", "Hose 1/2\\" R2"). Leave out the serial number and the HSN code.
- qty: the number in the quantity column as printed. unit: the unit printed next to it or in the unit / per column (NOS, PCS, MTR, KG, LTR, SET, BOX, FT...), else null.
- rate: the price for one of that qty unit, BEFORE GST and after any discount on that line.
- amount: the line's value before GST, as printed in the amount / taxable value column. If the amount column already includes GST, give the value before GST (qty x rate).
- If the line also gives a total weight or length (for example a "Total Kg" column of 180 with a rate of 150 per kg), also give altQty (180), altUnit ("kg") and altRate (150); then rate = amount / qty.
- gstRate: the line's GST % if printed (CGST % + SGST %, or IGST %), else null.
- billNo: the invoice / bill number (not an e-way bill, order or challan number). date: the invoice date as YYYY-MM-DD.
- subtotal: total before GST. gstRate (bill): the GST % if one rate applies to the bill. taxAmount: total GST. total: the grand total as printed.
- Never guess a value that is not printed: use null.`;

/** The answer's shape (Gemini structured output) */
export const BILL_SCHEMA = {
  type: 'object',
  properties: {
    billNo: { type: 'string', nullable: true },
    date: { type: 'string', nullable: true },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          qty: { type: 'number' },
          unit: { type: 'string', nullable: true },
          rate: { type: 'number', nullable: true },
          amount: { type: 'number', nullable: true },
          gstRate: { type: 'number', nullable: true },
          altQty: { type: 'number', nullable: true },
          altUnit: { type: 'string', nullable: true },
          altRate: { type: 'number', nullable: true },
        },
        required: ['name', 'qty'],
      },
    },
    subtotal: { type: 'number', nullable: true },
    gstRate: { type: 'number', nullable: true },
    taxAmount: { type: 'number', nullable: true },
    total: { type: 'number', nullable: true },
  },
  required: ['items'],
} as const;

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(String(v ?? '').replace(/,/g, '')));
const positive = (v: any) => {
  const n = num(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const snapGstRate = (rate: number) => [0, 5, 12, 18, 28].reduce((best, r) => (Math.abs(r - rate) < Math.abs(best - rate) ? r : best), 18);

/** "2026-11-04" → that day at noon */
function aiDate(text: any): Date | undefined {
  const m = String(text || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return date.getMonth() === Number(m[2]) - 1 ? date : undefined;
}

/** The AI's answer (JSON text or object) → the bill as the check screen shows it. */
export function parsedBillFromAi(answer: string | object): ParsedBill {
  const data: any = typeof answer === 'string' ? JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, '')) : answer;
  const items: ParsedBillItem[] = [];
  for (const raw of Array.isArray(data?.items) ? data.items : []) {
    const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim();
    const qty = positive(raw?.qty);
    let rate = positive(raw?.rate);
    let amount = positive(raw?.amount);
    if (!name || !qty || (!rate && !amount)) continue;
    if (!amount) amount = qty * rate;
    if (!rate) rate = amount / qty;
    // The amount printed is what the line costs (a discount, or a rate per kg): the rate follows it
    if (Math.abs(qty * rate - amount) > Math.max(1, amount * 0.01)) rate = amount / qty;
    const altQty = positive(raw?.altQty);
    const altRate = positive(raw?.altRate);
    const altUnit = unitFromWord(raw?.altUnit ?? undefined);
    const gst = num(raw?.gstRate);
    items.push({
      name,
      qty: round3(qty),
      unit: unitFromWord(raw?.unit ?? undefined),
      rate: round2(rate),
      amount: round2(amount),
      ...(Number.isFinite(gst) && gst >= 0 && gst <= 28 ? { gstRate: gst } : {}),
      ...(altQty && altRate && altUnit && Math.abs(altQty * altRate - amount) <= Math.max(1, amount * 0.01)
        ? { alt: { qty: round3(altQty), unit: altUnit, rate: round2(altRate) } }
        : {}),
    });
  }
  const subtotal = items.length ? round2(items.reduce((s, i) => s + i.amount, 0)) : positive(data?.subtotal) || undefined;
  const total = positive(data?.total) || undefined;
  let gstRate: number | undefined;
  const billRate = num(data?.gstRate);
  if (Number.isFinite(billRate) && billRate >= 0 && billRate <= 28) gstRate = snapGstRate(billRate);
  if (gstRate === undefined) {
    const lineRates = items.map((i) => i.gstRate).filter((r): r is number => r !== undefined);
    if (lineRates.length) gstRate = snapGstRate(lineRates.sort((a, b) => a - b)[Math.floor(lineRates.length / 2)]);
  }
  let tax: number | undefined;
  if (subtotal !== undefined && total !== undefined && total >= subtotal) {
    tax = round2(total - subtotal);
    const percent = subtotal > 0 ? (tax / subtotal) * 100 : NaN;
    if (gstRate === undefined && percent >= 0 && percent <= 30) gstRate = snapGstRate(percent);
  }
  const billNo = String(data?.billNo ?? '').trim();
  return {
    billNo: billNo || undefined,
    date: aiDate(data?.date),
    items,
    subtotal,
    gstRate,
    tax,
    total,
    hasText: true,
  };
}
