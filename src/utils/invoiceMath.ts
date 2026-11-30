/** Invoice maths for "New Invoice" in the app (typed boxes are text). */
export interface InvoiceItemInput {
  name: string;
  quantity: string;
  price: string;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export interface InvoiceLine {
  name: string;
  quantity: number;
  price: number; // per piece, before GST
  total: number; // quantity × price
  mrp?: number; // per piece incl. GST, when the price was typed with GST included
}

/**
 * Invoice lines and totals. With "Prices include GST" the typed prices are MRP (GST included):
 * the price before GST is worked out (MRP ÷ (1 + GST%)), and before-GST total + GST = the MRP total.
 */
export function calculateInvoice(
  items: InvoiceItemInput[],
  taxPercentText: string,
  pricesIncludeTax: boolean,
  discountText: string,
  discountType: 'percent' | 'rupees'
) {
  const taxRate = parseFloat(taxPercentText) || 0;
  const inclusive = pricesIncludeTax && taxRate > 0;
  const lines: InvoiceLine[] = items
    .filter((i) => i.name.trim() && (parseFloat(i.price) || 0) > 0)
    .map((i) => {
      const quantity = parseFloat(i.quantity) || 1;
      const typed = parseFloat(i.price) || 0;
      if (!inclusive) return { name: i.name.trim(), quantity, price: typed, total: quantity * typed };
      const price = typed / (1 + taxRate / 100);
      return { name: i.name.trim(), quantity, price: round2(price), total: round2(quantity * price), mrp: typed };
    });

  // All typed rows count towards the totals shown while typing (also before a name is entered)
  const rowTotal = (i: InvoiceItemInput) => (parseFloat(i.quantity) || 0) * (parseFloat(i.price) || 0);
  const typedTotal = items.reduce((acc, i) => acc + rowTotal(i), 0);
  const subtotal = inclusive
    ? round2(items.reduce((acc, i) => acc + round2(rowTotal(i) / (1 + taxRate / 100)), 0))
    : round2(typedTotal);

  // The discount comes off BEFORE GST: GST is charged on the discounted amount (as on the GST
  // invoice website). A % discount is a % of the amount before GST; a ₹ discount is taken off it.
  const discountNum = Math.max(0, parseFloat(discountText) || 0);
  const discountVal = round2(
    Math.min(subtotal, discountType === 'percent' ? (subtotal * discountNum) / 100 : discountNum)
  );
  const taxable = round2(subtotal - discountVal);
  // Without a discount the MRP total stays exact (before-GST total + GST = MRP total)
  const tax =
    inclusive && discountVal === 0 ? round2(typedTotal - subtotal) : round2((taxable * taxRate) / 100);
  const grandTotal = round2(taxable + tax);
  return { lines, subtotal, tax, taxRate, inclusive, discountVal, taxable, grandTotal };
}
