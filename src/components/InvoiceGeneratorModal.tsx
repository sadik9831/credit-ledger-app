import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Alert,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import * as Print from 'expo-print';
import { router } from 'expo-router';
import { gstInvoiceHref } from '../utils/gstInvoice';
import { db } from '../firebaseConfig';
import { collection, deleteField, doc, writeBatch, query, where, getDocs } from '../firebase/firestore';
import { useBusiness } from '../context/BusinessContext';
import { useTheme } from '../context/ThemeContext';
import { formatDate, formatDateToDMY, parseDateInput, formatDateInputAsTyping } from '../utils/dateFilters';
import { shareNamedPdf } from '../utils/pdfExport';
import { toTitleCase, formatIndianAmount } from '../utils/textFormatting';
import { CUSTOMER_LEDGER } from '../utils/ledgerSync';
import { saveInBackground, previewPartyBalance } from '../utils/offlineWrites';
import { calculateInvoice, round2, type InvoiceLine } from '../utils/invoiceMath';
import { describeInvoiceEntry, ledgerAccountFor } from '../utils/customerLinks';
import { useStockItems } from '../hooks/useStockItems';
import { formatQty, formatStock, packOf, round3, sellPack, sellPriceFor, type StockItem } from '../utils/stock';
import { getStockLinesForRef, stageStockLinesForRef } from '../utils/stockWrites';
import { showMessage } from '../utils/dialogs';
import { StockItemSuggestions } from './stock/StockItemSuggestions';

export interface InvoiceItem {
  id: string;
  name: string;
  quantity: string;
  price: string;
  /** Picked from stock: saving the invoice takes it out of stock */
  itemId?: string;
  unit?: string;
  /** Billed by the pack: "1 Can", and each one is perUnit of the item's unit (26 L) */
  unitLabel?: string;
  perUnit?: number;
}

export interface CustomerOption {
  id: string;
  name: string;
  phone?: string;
  place?: string;
  /** Linked billing name: its bills go into this customer's account */
  ledgerCustomerId?: string;
  /** This customer's prices include GST (else GST is added on top). Remembered from their last bill. */
  pricesIncludeGst?: boolean;
}

/** A saved "New Invoice" ledger entry, opened again to change it */
export interface EditableInvoice {
  id: string;
  /** The account it is booked in */
  customerId: string;
  amount: number;
  date: any;
  invoiceNo?: string;
  invoiceDate?: string;
  items?: {
    name: string;
    quantity: number | string;
    price: number | string;
    mrp?: number;
    itemId?: string;
    unit?: string;
    unitLabel?: string;
    perUnit?: number;
  }[];
  taxPercent?: number;
  pricesIncludeTax?: boolean;
  discount?: number;
  customerName?: string;
  customerPhone?: string;
  billedToCustomerId?: string | null;
  billedToName?: string | null;
}

interface InvoiceModalProps {
  visible: boolean;
  onClose: () => void;
  customers?: CustomerOption[];
  userId?: string;
  initialCustomer?: CustomerOption;
  /** Open a saved invoice to change it (its items, prices, GST, discount, date, number) */
  editInvoice?: EditableInvoice | null;
}

/**
 * Calculates Indian Financial Year string (e.g. "2026-27")
 * In India, FY starts April 1 and ends March 31.
 */
export function getFinancialYearString(date = new Date()): string {
  const month = date.getMonth(); // 0-indexed: Jan=0, Mar=2, Apr=3
  const fullYear = date.getFullYear();
  const startYear = month >= 3 ? fullYear : fullYear - 1;
  const endYearShort = String(startYear + 1).slice(-2);
  return `${startYear}-${endYearShort}`;
}


/**
 * Calculates the next sequential invoice number for this user and financial year.
 * Follows strict sequential order: E-INV/2026-27/001, E-INV/2026-27/002, E-INV/2026-27/003...
 * Starts strictly from 001.
 */
export async function getNextSequentialInvoiceNumber(uid?: string, date = new Date()): Promise<string> {
  const fy = getFinancialYearString(date);
  const defaultFirst = `E-INV/${fy}/001`;
  if (!uid) return defaultFirst;

  try {
    const q = query(collection(db, 'transactions'), where('userId', '==', uid));
    const snap = await getDocs(q);

    let maxSeq = 0;
    const prefix = `E-INV/${fy}/`.toUpperCase();
    const legacyPrefix = `INV/${fy}/`.toUpperCase();

    snap.forEach((doc) => {
      const data = doc.data();
      const inv = data.invoiceNo;
      if (typeof inv === 'string') {
        const trimmed = inv.trim().toUpperCase();
        if (trimmed.startsWith(prefix)) {
          const numPart = trimmed.substring(prefix.length).trim();
          const parsed = parseInt(numPart, 10);
          if (!isNaN(parsed) && parsed > maxSeq) {
            maxSeq = parsed;
          }
        } else if (trimmed.startsWith(legacyPrefix)) {
          // If legacy INV/2026-27/XXX was used, only consider sequence numbers < 1000 so legacy 1001 doesn't ruin the sequence
          const numPart = trimmed.substring(legacyPrefix.length).trim();
          const parsed = parseInt(numPart, 10);
          if (!isNaN(parsed) && parsed > maxSeq && parsed < 1000) {
            maxSeq = parsed;
          }
        }
      }
    });

    const nextSeq = maxSeq + 1;
    const padded = String(nextSeq).padStart(3, '0');
    return `E-INV/${fy}/${padded}`;
  } catch (err) {
    console.error('Error getting next sequential invoice:', err);
    return defaultFirst;
  }
}

export function InvoiceGeneratorModal({
  visible,
  onClose,
  customers = [],
  userId,
  initialCustomer,
  editInvoice = null,
}: InvoiceModalProps) {
  const { profile } = useBusiness();
  const { colors } = useTheme();

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  // Requirement 3: Standard format like INV/2026-27/001 & editable invoice date
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(formatDateToDMY());

  // Requirement 4: Searchable scroll-down customer dropdown
  const [customerSearch, setCustomerSearch] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);

  const [items, setItems] = useState<InvoiceItem[]>([
    { id: '1', name: '', quantity: '1', price: '' },
  ]);
  const [discount, setDiscount] = useState('');
  const [discountType, setDiscountType] = useState<'percent' | 'rupees'>('percent');
  const [taxPercent, setTaxPercent] = useState('');
  // "Add GST to this bill": off = only the selling prices, no GST anywhere (a bill for reference)
  const [gstBill, setGstBill] = useState(false);
  // Prices typed are MRP (GST included); the price before GST is worked out
  const [pricesIncludeTax, setPricesIncludeTax] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loadingInvoiceNo, setLoadingInvoiceNo] = useState(false);

  useEffect(() => {
    if (!visible) return;

    let isMounted = true;
    const fy = getFinancialYearString();

    if (editInvoice) {
      // A saved invoice: open it as it was saved
      queueMicrotask(() => {
        if (!isMounted) return;
        const inclusive = !!editInvoice.pricesIncludeTax;
        setInvoiceNumber(editInvoice.invoiceNo || '');
        setInvoiceDate(editInvoice.invoiceDate || formatDateToDMY(editInvoice.date));
        setCustomerName(editInvoice.billedToName || editInvoice.customerName || initialCustomer?.name || '');
        setCustomerPhone(editInvoice.customerPhone || '');
        setSelectedCustomerId(editInvoice.billedToCustomerId || editInvoice.customerId);
        setIsCustomerDropdownOpen(false);
        setCustomerSearch('');
        setItems(
          (editInvoice.items || []).map((line, index) => ({
            id: `e${index}`,
            name: line.name,
            quantity: String(line.quantity ?? 1),
            price: String(inclusive && line.mrp ? line.mrp : line.price ?? ''),
            ...(line.itemId ? { itemId: line.itemId, unit: line.unit } : {}),
            ...(line.unitLabel && Number(line.perUnit) > 0 ? { unitLabel: line.unitLabel, perUnit: Number(line.perUnit) } : {}),
          }))
        );
        setDiscount(editInvoice.discount ? String(editInvoice.discount) : '');
        setDiscountType('rupees');
        setTaxPercent(editInvoice.taxPercent ? String(editInvoice.taxPercent) : '');
        setGstBill(Number(editInvoice.taxPercent) > 0);
        setPricesIncludeTax(inclusive);
        setLoadingInvoiceNo(false);
      });
      return () => {
        isMounted = false;
      };
    }

    queueMicrotask(() => {
      if (!isMounted) return;
      setInvoiceDate(formatDateToDMY());
      setInvoiceNumber(`E-INV/${fy}/001`);
      setLoadingInvoiceNo(true);

      if (initialCustomer) {
        setCustomerName(initialCustomer.name);
        setCustomerPhone(initialCustomer.phone || '');
        setSelectedCustomerId(initialCustomer.id);
        setIsCustomerDropdownOpen(false);
      } else {
        setCustomerName('');
        setCustomerPhone('');
        setSelectedCustomerId(null);
        setIsCustomerDropdownOpen(false);
      }

      setCustomerSearch('');
      setItems([{ id: '1', name: '', quantity: '1', price: '' }]);
      setDiscount('');
      setDiscountType('percent');
      setTaxPercent('');
      setGstBill(false);
      setPricesIncludeTax(!!initialCustomer?.pricesIncludeGst);
    });

    // Fetch next sequential invoice number from existing transactions
    getNextSequentialInvoiceNumber(userId)
      .then((seqNo) => {
        if (isMounted) {
          setInvoiceNumber(seqNo);
          setLoadingInvoiceNo(false);
        }
      })
      .catch((err) => {
        console.error('Invoice sequential lookup error:', err);
        if (isMounted) setLoadingInvoiceNo(false);
      });

    return () => {
      isMounted = false;
    };
  }, [visible, initialCustomer, userId, editInvoice]);

  const handleSelectCustomer = (c: CustomerOption) => {
    setCustomerName(c.name);
    setCustomerPhone(c.phone || '');
    setSelectedCustomerId(c.id);
    setIsCustomerDropdownOpen(false);
    // Bill this customer the way they were billed last time: GST included or + GST
    setGstMode(!!c.pricesIncludeGst);
  };

  const handleClearSelectedCustomer = () => {
    setSelectedCustomerId(null);
    setCustomerName('');
    setCustomerPhone('');
  };

  const addItem = () => {
    setItems((prev) => [
      ...prev,
      { id: Date.now().toString(), name: '', quantity: '1', price: '' },
    ]);
  };

  const removeItem = (id: string) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const updateItem = (id: string, field: keyof InvoiceItem, value: string) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  // Stock: the item box suggests stock items; a picked item is taken out of stock on save
  const stockItems = useStockItems(userId, visible);
  const stockById = new Map(stockItems.map((i) => [i.id, i]));

  /** Typing in the item box: once the name differs from the picked stock item, it is a typed item again. */
  const changeItemName = (id: string, value: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const picked = item.itemId ? stockById.get(item.itemId) : undefined;
        if (picked && picked.name === value.trim()) return { ...item, name: value };
        // The item taken out of the box (name cleared, or no longer the picked stock item): its price goes too
        const clearPrice = !value.trim() || !!item.itemId;
        return {
          ...item,
          name: value,
          itemId: undefined,
          unit: undefined,
          unitLabel: undefined,
          perUnit: undefined,
          ...(clearPrice ? { price: '' } : {}),
        };
      })
    );
  };

  /** Prices are filled as with GST inside when the bill has no GST (the price the customer pays). */
  const fillMode = gstBill ? pricesIncludeTax : true;

  /** Stock lines filled from the card get the card's price for the new way; typed prices stay. */
  const repriceLines = (from: boolean, to: boolean) => {
    if (from === to) return;
    setItems((prev) =>
      prev.map((line) => {
        const stockItem = line.itemId ? stockById.get(line.itemId) : undefined;
        if (!stockItem) return line;
        const filled = sellPriceFor(stockItem, from);
        if (!filled || Math.abs((parseFloat(line.price) || 0) - filled) > 0.001) return line;
        return { ...line, price: String(sellPriceFor(stockItem, to)) };
      })
    );
  };

  /** "Add GST to this bill": on = GST % (from the items, else 18) and GST included / + GST as before. */
  const changeGstBill = (on: boolean) => {
    if (on === gstBill) return;
    repriceLines(gstBill ? pricesIncludeTax : true, on ? pricesIncludeTax : true);
    if (on && !taxPercent.trim()) {
      const firstStock = items.map((i) => (i.itemId ? stockById.get(i.itemId) : undefined)).find(Boolean);
      setTaxPercent(String(Number(firstStock?.gstRate) > 0 ? firstStock!.gstRate : 18));
    }
    setGstBill(on);
  };

  /**
   * GST included / + GST. Lines filled from an MRP item get its price for the new way (the same
   * price for a normal item); prices typed by hand stay as they are.
   */
  const setGstMode = (next: boolean) => {
    if (next === pricesIncludeTax) return;
    // Without GST on the bill the prices stay as filled (the price the customer pays)
    if (gstBill) repriceLines(pricesIncludeTax, next);
    setPricesIncludeTax(next);
  };

  const pickStockItem = (id: string, stockItem: StockItem) => {
    const price = sellPriceFor(stockItem, fillMode);
    // Sold by the pack (oil by the can): the line is "1 Can" at the price per can
    const pack = sellPack(stockItem);
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              name: stockItem.name,
              itemId: stockItem.id,
              unit: stockItem.unit,
              unitLabel: pack?.label,
              perUnit: pack?.qty,
              price: price ? String(price) : item.price,
            }
          : item
      )
    );
    if (gstBill && !taxPercent.trim() && Number(stockItem.gstRate) > 0) setTaxPercent(String(stockItem.gstRate));
  };

  /** A line of an item with a pack: bill by the pack ("1 Can") or loose in its own unit (L). */
  const setLinePack = (id: string, byPack: boolean) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const stockItem = item.itemId ? stockById.get(item.itemId) : undefined;
        const pack = packOf(stockItem);
        if (!stockItem || !pack || byPack === !!item.perUnit) return item;
        // The card's price for a pack / for one unit (its price is per pack when it is sold by the pack)
        const cardPrice = sellPriceFor(stockItem, fillMode);
        const cardFor = (packed: boolean) =>
          round2(sellPack(stockItem) ? (packed ? cardPrice : cardPrice / pack.qty) : packed ? cardPrice * pack.qty : cardPrice);
        const price = parseFloat(item.price);
        // The card's price stays exact both ways (no paise lost); a typed price is converted
        const newPrice = !(price > 0)
          ? item.price
          : cardPrice > 0 && Math.abs(price - cardFor(!byPack)) < 0.011
            ? String(cardFor(byPack))
            : String(round2(byPack ? price * pack.qty : price / pack.qty));
        return byPack
          ? { ...item, unitLabel: pack.label, perUnit: pack.qty, price: newPrice }
          : { ...item, unitLabel: undefined, perUnit: undefined, price: newPrice };
      })
    );
  };

  const { lines, subtotal, tax, taxRate, inclusive, discountVal, taxable, grandTotal } = calculateInvoice(
    items,
    gstBill ? taxPercent : '',
    gstBill && pricesIncludeTax,
    discount,
    discountType
  );

  // Filter customers for dropdown search
  const filteredCustomers = customers.filter((c) => {
    if (!customerSearch.trim()) return true;
    const q = customerSearch.toLowerCase().trim();
    return (
      c.name.toLowerCase().includes(q) ||
      (c.phone && c.phone.toLowerCase().includes(q)) ||
      (c.place && c.place.toLowerCase().includes(q))
    );
  });

  const selectedCustomerObj = customers.find((c) => c.id === selectedCustomerId) || initialCustomer;

  /**
   * Requirement 1: Primary action ONLY stores the data in Firestore (no forced download).
   */
  const handleSaveInvoice = async (alsoPrint = false) => {
    if (!customerName.trim()) {
      Alert.alert('Required', 'Please enter or select a customer name');
      return;
    }

    if (!invoiceNumber.trim()) {
      Alert.alert('Required', 'Please enter an invoice number');
      return;
    }

    if (invoiceDate.trim() && !parseDateInput(invoiceDate)) {
      Alert.alert('Invalid Date', 'Please enter the invoice date as DD/MM/YYYY (e.g. 23/11/2026).');
      return;
    }

    const validItems = items.filter((i) => i.name.trim() && (parseFloat(i.price) || 0) > 0);
    if (lines.length === 0) {
      Alert.alert('Required', 'Please add at least one item with a valid price.');
      return;
    }

    setIsSubmitting(true);

    try {
      // New customer (if any) + invoice are saved together. Not awaited: offline they are stored
      // on the phone at once and uploaded automatically when the internet is back.
      const batch = writeBatch(db);
      let resolvedCustomerId = selectedCustomerId;

      // If customer wasn't picked from list, resolve or auto-create customer document in Firestore
      if (!editInvoice && !resolvedCustomerId && userId && customerName.trim()) {
        const existing = customers.find(
          (c) => c.name.toLowerCase().trim() === customerName.toLowerCase().trim()
        );
        if (existing) {
          resolvedCustomerId = existing.id;
        } else {
          const newRef = doc(collection(db, 'customers'));
          batch.set(newRef, {
            userId,
            name: toTitleCase(customerName),
            phone: customerPhone.trim(),
            place: '',
            isFavorite: false,
            currentBalance: 0,
            txnCount: 0,
            ...(gstBill ? { pricesIncludeGst: pricesIncludeTax } : {}),
            createdAt: new Date(),
          });
          resolvedCustomerId = newRef.id;
        }
      }

      // Lines keep the stock item they were picked from (lines are made from the valid items, in order)
      const lineItemsData = lines.map((line, index) => {
        const source = validItems[index];
        if (!source?.itemId) return line;
        return {
          ...line,
          itemId: source.itemId,
          unit: source.unit,
          ...(source.perUnit ? { unitLabel: source.unitLabel, perUnit: source.perUnit } : {}),
        };
      });

      const now = new Date();
      // DD/MM/YYYY input → Date (keeps the current time of day so same-day entries sort correctly)
      const finalDate: Date = parseDateInput(invoiceDate) ?? now;

      // A linked billing name (e.g. a company) sends its bills to the main account (its owner)
      const billedCustomer = resolvedCustomerId ? customers.find((c) => c.id === resolvedCustomerId) : undefined;
      const account = billedCustomer ? ledgerAccountFor(customers, billedCustomer) : undefined;
      const billedElsewhere = !!billedCustomer && !!account && account.id !== billedCustomer.id;
      // A saved invoice stays in the account it is booked in
      const ledgerCustomerId = editInvoice ? editInvoice.customerId : billedElsewhere && account ? account.id : resolvedCustomerId;

      // Remember for the customer on the bill: GST included or + GST (their next bill starts so)
      if (gstBill && billedCustomer && !!billedCustomer.pricesIncludeGst !== pricesIncludeTax) {
        batch.update(doc(db, 'customers', billedCustomer.id), { pricesIncludeGst: pricesIncludeTax });
      }

      // Store in transactions collection
      if (userId && ledgerCustomerId) {
        const txRef = editInvoice ? doc(db, 'transactions', editInvoice.id) : doc(collection(db, 'transactions'));
        // Editing: the invoice's earlier stock lines are replaced by the new ones
        const oldMoves = editInvoice ? await getStockLinesForRef(userId, editInvoice.id) : [];
        // Items picked from stock go out of stock together with the invoice
        stageStockLinesForRef(
          batch,
          userId,
          {
            collection: 'transactions',
            id: txRef.id,
            label: `Invoice ${invoiceNumber.trim()} · ${(billedCustomer?.name || customerName).trim()}`,
            type: 'sale',
            date: finalDate,
          },
          validItems
            .filter((i) => i.itemId)
            .map((i) => {
              // A pack (1 Can) takes its quantity out of stock (26 L)
              const perUnit = Number(i.perUnit) > 0 ? Number(i.perUnit) : 1;
              const unitPrice = (parseFloat(i.price) || 0) / perUnit;
              return {
                itemId: i.itemId as string,
                qty: -round3((parseFloat(i.quantity) || 0) * perUnit),
                unitPrice,
                // Before GST and after the discount, for the profit report ("prices include GST": the GST is taken out)
                netPrice: (inclusive ? unitPrice / (1 + taxRate / 100) : unitPrice) * (subtotal > 0 ? taxable / subtotal : 1),
              };
            }),
          oldMoves,
          stockById
        );
        const invoiceFields = {
          customerId: ledgerCustomerId,
          userId,
          type: 'credit',
          amount: grandTotal,
          description: describeInvoiceEntry(
            invoiceNumber,
            validItems.map((i) => i.name),
            billedElsewhere && billedCustomer ? billedCustomer.name : undefined
          ),
          ...(billedElsewhere && billedCustomer
            ? { billedToCustomerId: billedCustomer.id, billedToName: billedCustomer.name }
            : {}),
          invoiceNo: invoiceNumber.trim(),
          invoiceDate: formatDateToDMY(finalDate),
          items: lineItemsData,
          subtotal,
          tax,
          taxPercent: taxRate,
          discount: discountVal,
          grandTotal,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          date: finalDate,
        };
        if (editInvoice) {
          batch.update(txRef, {
            ...invoiceFields,
            pricesIncludeTax: inclusive ? true : deleteField(),
            updatedAt: now,
          });
        } else {
          batch.set(txRef, { ...invoiceFields, ...(inclusive ? { pricesIncludeTax: true } : {}), createdAt: now });
        }
        saveInBackground(batch.commit(), 'invoice');

        // Customer directory balance updates straight away (offline too)
        previewPartyBalance(
          CUSTOMER_LEDGER,
          { id: ledgerCustomerId },
          editInvoice
            ? { balance: grandTotal - (Number(editInvoice.amount) || 0), count: 0, date: finalDate }
            : { balance: grandTotal, count: 1, date: finalDate }
        );
      }

      // If optional print was explicitly tapped
      if (alsoPrint) {
        await printInvoicePDF(lines, validItems.map((i) => (i.perUnit ? i.unitLabel || '' : '')));
      }

      showMessage(
        editInvoice ? 'Invoice Updated ✅' : 'Invoice Saved! ✅',
        editInvoice
          ? `Invoice ${invoiceNumber} updated.\nAmount ₹${formatIndianAmount(grandTotal)}.`
          : `Invoice ${invoiceNumber} stored successfully!\nAmount ₹${formatIndianAmount(grandTotal)} recorded in ${
              billedElsewhere && account ? `${account.name}'s ledger` : 'ledger'
            }.`
      );
      onClose();
    } catch (error) {
      console.error('Invoice save error:', error);
      Alert.alert('Error', 'Failed to store invoice. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const printInvoicePDF = async (invoiceLines: InvoiceLine[], unitLabels: string[] = []) => {
    try {
      const itemsHtml = invoiceLines
        .map((item, idx) => {
          // "1 Can" for an item billed by the pack; other lines show the quantity only
          const q = unitLabels[idx] ? `${item.quantity} ${unitLabels[idx]}` : item.quantity;
          const p = item.price;
          const total = item.total;
          return `
            <tr>
              <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center;">${idx + 1}</td>
              <td style="padding: 10px; border-bottom: 1px solid #E2E8F0;">
                <strong>${item.name}</strong>
              </td>
              <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: center;">${q}</td>
              <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right;">₹${formatIndianAmount(p)}</td>
              <td style="padding: 10px; border-bottom: 1px solid #E2E8F0; text-align: right; font-weight: bold;">₹${formatIndianAmount(total)}</td>
            </tr>
          `;
        })
        .join('');

      const html = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>Invoice - ${invoiceNumber}</title>
            <style>
              body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1E293B; padding: 24px; margin: 0; background-color: #ffffff; }
              .header { display: flex; justify-content: space-between; border-bottom: 3px solid #0E5E5A; padding-bottom: 16px; margin-bottom: 24px; }
              .biz-name { font-size: 26px; font-weight: 800; color: #0E5E5A; margin: 0; }
              .biz-sub { font-size: 13px; color: #64748B; margin: 3px 0; }
              .inv-title { font-size: 26px; font-weight: 800; color: #0F172A; text-align: right; margin: 0; }
              .inv-meta { text-align: right; font-size: 13px; color: #64748B; margin: 3px 0; }
              .details-grid { display: flex; gap: 20px; margin-bottom: 24px; }
              .box { flex: 1; background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px; }
              .box-title { font-size: 11px; text-transform: uppercase; font-weight: 700; color: #64748B; margin-bottom: 6px; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
              th { background-color: #0E5E5A; color: white; padding: 10px; text-align: left; font-size: 13px; }
              .totals-table { width: 320px; margin-left: auto; margin-bottom: 30px; font-size: 14px; }
              .totals-table td { padding: 8px; }
              .grand-total { font-size: 18px; font-weight: 800; color: #0E5E5A; border-top: 2px solid #0E5E5A; }
              .footer { border-top: 1px solid #E2E8F0; padding-top: 16px; font-size: 12px; color: #64748B; text-align: center; }
            </style>
          </head>
          <body>
            <div class="header">
              <div>
                <h1 class="biz-name">💰 ${profile.businessName || 'Credit Ledger'}</h1>
                ${profile.ownerName ? `<p class="biz-sub">Proprietor: ${profile.ownerName}</p>` : ''}
                ${profile.phone ? `<p class="biz-sub">Phone: ${profile.phone}</p>` : ''}
                ${profile.address ? `<p class="biz-sub">${profile.address}</p>` : ''}
                ${profile.gstNumber && tax > 0 ? `<p class="biz-sub">GST: ${profile.gstNumber}</p>` : ''}
              </div>
              <div>
                <h2 class="inv-title">${tax > 0 ? 'TAX INVOICE' : 'INVOICE'}</h2>
                <p class="inv-meta"><strong>Invoice No:</strong> ${invoiceNumber}</p>
                <p class="inv-meta"><strong>Date:</strong> ${formatDate(parseDateInput(invoiceDate) ?? new Date())}</p>
              </div>
            </div>

            <div class="details-grid">
              <div class="box">
                <div class="box-title">Billed To (Customer)</div>
                <div style="font-size: 16px; font-weight: 700; color: #0F172A;">${customerName}</div>
                <div style="font-size: 13px; color: #64748B; margin-top: 4px;">Phone: ${customerPhone || '—'}</div>
              </div>

              ${
                profile.upiId
                  ? `
                <div class="box" style="border-left: 4px solid #10B981;">
                  <div class="box-title">Payment Options</div>
                  <div style="font-size: 14px; font-weight: 600; color: #10B981;">Pay via UPI</div>
                  <div style="font-size: 13px; font-weight: bold; color: #0F172A; margin-top: 4px;">${profile.upiId}</div>
                  <div style="font-size: 11px; color: #64748B; margin-top: 2px;">Scan & pay via GPay / PhonePe / Paytm</div>
                </div>
              `
                  : ''
              }
            </div>

            <table>
              <thead>
                <tr>
                  <th style="width: 40px; text-align: center;">#</th>
                  <th>Item Description</th>
                  <th style="width: 60px; text-align: center;">Qty</th>
                  <th style="width: 100px; text-align: right;">Unit Price</th>
                  <th style="width: 120px; text-align: right;">Amount</th>
                </tr>
              </thead>
              <tbody>
                ${itemsHtml}
              </tbody>
            </table>

            ${inclusive ? `<p style="font-size: 11px; color: #64748B; margin: -12px 0 16px;">Prices shown before GST (MRP includes ${taxRate}% GST).</p>` : ''}

            <table class="totals-table">
              <tr>
                <td style="color: #64748B;">Subtotal:</td>
                <td style="text-align: right; font-weight: 600;">₹${formatIndianAmount(subtotal)}</td>
              </tr>
              ${
                discountVal > 0
                  ? `
                <tr>
                  <td style="color: #64748B;">Discount:</td>
                  <td style="text-align: right; font-weight: 600; color: #EF4444;">- ₹${formatIndianAmount(discountVal)}</td>
                </tr>
                <tr>
                  <td style="color: #64748B;">Amount after discount:</td>
                  <td style="text-align: right; font-weight: 600;">₹${formatIndianAmount(taxable)}</td>
                </tr>
              `
                  : ''
              }
              ${
                tax > 0
                  ? `
                <tr>
                  <td style="color: #64748B;">Tax (${taxRate}%):</td>
                  <td style="text-align: right; font-weight: 600;">+ ₹${formatIndianAmount(tax)}</td>
                </tr>
              `
                  : ''
              }
              <tr class="grand-total">
                <td>Grand Total:</td>
                <td style="text-align: right;">₹${formatIndianAmount(grandTotal)}</td>
              </tr>
            </table>


            <div class="footer">
              <p>Thank you for choosing ${profile.businessName || 'our business'}! We appreciate your loyalty.</p>
            </div>
          </body>
        </html>
      `;

      if (Platform.OS === 'web') {
        await Print.printAsync({ html });
      } else {
        const { uri } = await Print.printToFileAsync({ html });
        const cleanName = `Invoice_${(invoiceNumber || 'INV').replace(/[\/\\]/g, '-')}_${(customerName || 'Customer').trim()}`;
        await shareNamedPdf(uri, cleanName);
      }
    } catch (e) {
      console.warn('PDF printing error:', e);
    }
  };

  // Full GST invoice (CGST/SGST, bank details, scanner): the invoice website inside the app
  const openGstInvoice = () => {
    const customerId = selectedCustomerId || initialCustomer?.id;
    onClose();
    router.push(gstInvoiceHref(customerId || undefined));
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={[styles.modalOverlay, { backgroundColor: colors.modalOverlay }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
          {/* Header */}
          <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {editInvoice ? '✏️ Edit Invoice' : '🧾 Create & Save Invoice'}
              </Text>
              <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
                {editInvoice
                  ? 'Change items, prices, GST or discount. Stock and the ledger follow.'
                  : 'Stores itemized bill directly in customer ledger'}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Text style={{ fontSize: 22, color: colors.textSecondary }}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scrollBody}
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled
          >
            {/* Requirement 3: Editable Invoice Number and Editable Invoice Date */}
            <View style={styles.row}>
              <View style={[styles.fieldGroup, { flex: 1.2, marginRight: 8 }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginBottom: 0 }]}>Invoice No. *</Text>
                  <TouchableOpacity
                    onPress={async () => {
                      setLoadingInvoiceNo(true);
                      const seq = await getNextSequentialInvoiceNumber(userId);
                      setInvoiceNumber(seq);
                      setLoadingInvoiceNo(false);
                    }}
                    disabled={loadingInvoiceNo}
                  >
                    <Text style={{ fontSize: 11, color: colors.primary, fontWeight: '700' }}>
                      {loadingInvoiceNo ? 'Updating...' : '↺ Next Seq'}
                    </Text>
                  </TouchableOpacity>
                </View>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.inputBg,
                      borderColor: colors.primaryLight,
                      color: colors.text,
                      fontWeight: '700',
                    },
                  ]}
                  placeholder="e.g. E-INV/2026-27/001"
                  value={invoiceNumber}
                  onChangeText={setInvoiceNumber}
                  placeholderTextColor="#999"
                />
                <Text style={{ fontSize: 10, color: colors.textSecondary, marginTop: 3 }}>
                  Ordered sequentially • Edit manually anytime
                </Text>
              </View>

              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Invoice Date *</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="DD/MM/YYYY"
                  value={invoiceDate}
                  onChangeText={(text) => setInvoiceDate(formatDateInputAsTyping(text))}
                  keyboardType="number-pad"
                  maxLength={10}
                  placeholderTextColor="#999"
                />
              </View>
            </View>

            {/* Requirement 4: Quick Select Customer with scroll down and search bar */}
            {customers.length > 0 && (
              <View style={[styles.customerSelectContainer, { borderColor: colors.border }]}>
                {selectedCustomerId ? (
                  <View style={[styles.selectedCustomerCard, { backgroundColor: colors.surfaceSecondary }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.selectedCustomerLabel, { color: colors.textSecondary }]}>
                        Selected Customer:
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <Text style={[styles.selectedCustomerName, { color: colors.primary }]}>
                          {customerName}
                        </Text>
                        {selectedCustomerObj?.place ? (
                          <Text style={[styles.selectedCustomerPlace, { color: colors.textSecondary }]}>
                            (📍 {selectedCustomerObj.place})
                          </Text>
                        ) : null}
                      </View>
                      {customerPhone ? (
                        <Text style={[styles.selectedCustomerPhone, { color: colors.textSecondary }]}>
                          📞 {customerPhone}
                        </Text>
                      ) : null}
                    </View>

                    {editInvoice ? null : (
                      <>
                        <TouchableOpacity
                          style={[styles.changeCustomerBtn, { borderColor: colors.border }]}
                          onPress={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                        >
                          <Text style={[styles.changeCustomerBtnText, { color: colors.primary }]}>
                            {isCustomerDropdownOpen ? '▲ Close' : '▼ Change'}
                          </Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.clearCustomerBtn}
                          onPress={handleClearSelectedCustomer}
                        >
                          <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 13 }}>✕</Text>
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[
                      styles.openDropdownBtn,
                      { backgroundColor: colors.surfaceSecondary, borderColor: colors.border },
                    ]}
                    onPress={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                  >
                    <Text style={[styles.openDropdownBtnText, { color: colors.text }]}>
                      👤 Select Customer from Directory ({customers.length})
                    </Text>
                    <Text style={{ fontSize: 14, color: colors.primary, fontWeight: '700' }}>
                      {isCustomerDropdownOpen ? '▲' : '▼'}
                    </Text>
                  </TouchableOpacity>
                )}

                {/* Dropdown with search bar and vertical scroll down */}
                {isCustomerDropdownOpen && (
                  <View style={[styles.dropdownBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <TextInput
                      style={[
                        styles.dropdownSearchInput,
                        {
                          backgroundColor: colors.inputBg,
                          borderColor: colors.border,
                          color: colors.text,
                        },
                      ]}
                      placeholder="🔍 Search customer by name, village, or phone..."
                      value={customerSearch}
                      onChangeText={setCustomerSearch}
                      placeholderTextColor="#999"
                      autoFocus
                    />

                    <ScrollView
                      style={styles.dropdownScrollView}
                      nestedScrollEnabled
                      showsVerticalScrollIndicator
                    >
                      {filteredCustomers.length === 0 ? (
                        <View style={styles.dropdownEmptyState}>
                          <Text style={[styles.dropdownEmptyText, { color: colors.textSecondary }]}>
                            No matching customers found. You can type details manually below.
                          </Text>
                        </View>
                      ) : (
                        filteredCustomers.map((c) => {
                          const isSelected = selectedCustomerId === c.id;
                          return (
                            <TouchableOpacity
                              key={c.id}
                              style={[
                                styles.dropdownItemRow,
                                { borderBottomColor: colors.border },
                                isSelected && { backgroundColor: colors.primarySoft },
                              ]}
                              onPress={() => handleSelectCustomer(c)}
                            >
                              <View style={{ flex: 1 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                  <Text style={[styles.dropdownItemName, { color: colors.text }]}>
                                    {c.name}
                                  </Text>
                                  {c.place ? (
                                    <Text style={[styles.dropdownItemPlace, { color: colors.textSecondary }]}>
                                      📍 {c.place}
                                    </Text>
                                  ) : null}
                                </View>
                                {c.phone ? (
                                  <Text style={[styles.dropdownItemPhone, { color: colors.textSecondary }]}>
                                    {c.phone}
                                  </Text>
                                ) : null}
                              </View>
                              {isSelected && (
                                <Text style={{ color: colors.primary, fontWeight: 'bold' }}>✓</Text>
                              )}
                            </TouchableOpacity>
                          );
                        })
                      )}
                    </ScrollView>
                  </View>
                )}
              </View>
            )}

            {/* Customer Details Inputs */}
            <View style={styles.row}>
              <View style={[styles.fieldGroup, { flex: 1, marginRight: 8 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Customer Name *</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="e.g. Ramesh Kumar"
                  value={customerName}
                  onChangeText={setCustomerName}
                  onBlur={() => setCustomerName((prev) => toTitleCase(prev))}
                  autoCapitalize="words"
                  autoCorrect={false}
                  placeholderTextColor="#999"
                />
              </View>
              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Phone Number</Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="e.g. 9876543210"
                  keyboardType="phone-pad"
                  value={customerPhone}
                  onChangeText={setCustomerPhone}
                  placeholderTextColor="#999"
                />
              </View>
            </View>

            {/* Line Items */}
            <View style={styles.sectionDivider} />
            <View style={styles.itemsHeader}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>Itemized Products / Services</Text>
              <TouchableOpacity onPress={addItem} style={[styles.addItemBtn, { backgroundColor: colors.secondary }]}>
                <Text style={styles.addItemBtnText}>+ Add Item</Text>
              </TouchableOpacity>
            </View>

            {items.map((item, index) => (
              <View
                key={item.id}
                style={[
                  styles.itemCard,
                  { backgroundColor: colors.surfaceSecondary, borderColor: colors.border },
                ]}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Text style={[styles.itemNumber, { color: colors.textSecondary }]}>
                    Item #{index + 1}
                  </Text>
                  {items.length > 1 && (
                    <TouchableOpacity onPress={() => removeItem(item.id)}>
                      <Text style={{ color: colors.danger, fontWeight: 'bold' }}>✕ Remove</Text>
                    </TouchableOpacity>
                  )}
                </View>

                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder="Product / Item Name (e.g. Basmati Rice 25kg)"
                  value={item.name}
                  onChangeText={(val) => changeItemName(item.id, val)}
                  placeholderTextColor="#999"
                />
                <StockItemSuggestions
                  items={stockItems}
                  typed={item.name}
                  pickedId={item.itemId}
                  onPick={(stockItem) => pickStockItem(item.id, stockItem)}
                />
                {(() => {
                  const picked = item.itemId ? stockById.get(item.itemId) : undefined;
                  if (!picked) return null;
                  // In the item's own unit (1 Can = 26 L)
                  const qty = (parseFloat(item.quantity) || 0) * (Number(item.perUnit) || 1);
                  const left = Number(picked.stock) || 0;
                  const short = !picked.isService && qty > left;
                  const pack = picked.isService ? null : packOf(picked);
                  return (
                    <View style={{ marginTop: -6, marginBottom: 8 }}>
                      <Text style={{ fontSize: 11.5, color: short ? colors.danger : colors.secondary }}>
                        {picked.isService
                          ? '📦 Service (no stock)'
                          : short
                            ? `📦 Only ${formatStock(left, picked)} in stock. You can still sell; it will show CHECK.`
                            : `📦 In stock ${formatStock(left, picked)} · ${formatStock(round3(left - qty), picked)} left after this bill`}
                      </Text>
                      {pack ? (
                        <TouchableOpacity onPress={() => setLinePack(item.id, !item.perUnit)} style={{ marginTop: 3 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: colors.primary }}>
                            {item.perUnit
                              ? `Billed by the ${pack.label} (1 ${pack.label} = ${formatQty(pack.qty, picked.unit)}) · tap to bill in ${formatQty(1, picked.unit).replace(/^1 /, '')}`
                              : `Billed in ${formatQty(1, picked.unit).replace(/^1 /, '')} · tap to bill by the ${pack.label}`}
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  );
                })()}

                <View style={styles.row}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <TextInput
                      style={[
                        styles.input,
                        { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                      ]}
                      placeholder="Qty"
                      keyboardType="numeric"
                      value={item.quantity}
                      onChangeText={(val) => updateItem(item.id, 'quantity', val)}
                      placeholderTextColor="#999"
                    />
                  </View>
                  <View style={{ flex: 2 }}>
                    <TextInput
                      style={[
                        styles.input,
                        { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                      ]}
                      placeholder={inclusive ? 'MRP incl. GST (₹)' : 'Unit Price (₹)'}
                      keyboardType="decimal-pad"
                      value={item.price}
                      onChangeText={(val) => updateItem(item.id, 'price', val)}
                      placeholderTextColor="#999"
                    />
                  </View>
                </View>
                {inclusive && (parseFloat(item.price) || 0) > 0 ? (
                  <Text style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>
                    = ₹{round2((parseFloat(item.price) || 0) / (1 + taxRate / 100)).toLocaleString('en-IN')} + {taxRate}% GST per piece
                  </Text>
                ) : null}
              </View>
            ))}

            {/* Discount and Tax */}
            <View style={styles.row}>
              <View style={[styles.fieldGroup, { flex: 1, marginRight: 8 }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginBottom: 0 }]}>
                    Discount ({discountType === 'percent' ? '%' : '₹'})
                  </Text>
                  <TouchableOpacity
                    onPress={() => setDiscountType(discountType === 'percent' ? 'rupees' : 'percent')}
                    style={{ paddingHorizontal: 6, paddingVertical: 2, backgroundColor: colors.surfaceSecondary, borderRadius: 4, borderWidth: 1, borderColor: colors.border }}
                  >
                    <Text style={{ fontSize: 10, color: colors.primary, fontWeight: '700' }}>
                      Switch to {discountType === 'percent' ? '₹ (Rupees)' : '% (Percent)'}
                    </Text>
                  </TouchableOpacity>
                </View>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                  ]}
                  placeholder={discountType === 'percent' ? 'e.g. 5' : 'e.g. 100'}
                  keyboardType="decimal-pad"
                  value={discount}
                  onChangeText={setDiscount}
                  placeholderTextColor="#999"
                />
              </View>
              {gstBill ? (
                <View style={[styles.fieldGroup, { flex: 1 }]}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Tax / GST (%)</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                    ]}
                    placeholder="0"
                    keyboardType="decimal-pad"
                    value={taxPercent}
                    onChangeText={setTaxPercent}
                    placeholderTextColor="#999"
                  />
                </View>
              ) : (
                <View style={{ flex: 1 }} />
              )}
            </View>

            {/* GST on this bill? Not ticked: only the selling prices (a bill for reference) */}
            <TouchableOpacity
              style={[
                styles.includeTaxRow,
                {
                  backgroundColor: gstBill ? colors.primarySoft : colors.surfaceSecondary,
                  borderColor: gstBill ? colors.primary : colors.border,
                },
              ]}
              onPress={() => changeGstBill(!gstBill)}
              activeOpacity={0.8}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: gstBill }}
            >
              <Text style={{ fontSize: 18, color: colors.primary }}>{gstBill ? '☑' : '☐'}</Text>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: colors.text }}>Add GST to this bill</Text>
                <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                  {gstBill ? 'GST is on this bill, as set below.' : 'Not ticked: only the selling prices. No GST on the bill.'}
                </Text>
              </View>
            </TouchableOpacity>

            {/* MRP: prices typed with GST included */}
            {gstBill && (
            <TouchableOpacity
              style={[
                styles.includeTaxRow,
                {
                  backgroundColor: pricesIncludeTax ? colors.primarySoft : colors.surfaceSecondary,
                  borderColor: pricesIncludeTax ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setGstMode(!pricesIncludeTax)}
              activeOpacity={0.8}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: pricesIncludeTax }}
            >
              <Text style={{ fontSize: 18, color: colors.primary }}>{pricesIncludeTax ? '☑' : '☐'}</Text>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: colors.text }}>Prices include GST</Text>
                <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                  {pricesIncludeTax
                    ? taxRate > 0
                      ? `Prices typed above include ${taxRate}% GST. The GST is taken out of them.`
                      : 'Enter the Tax / GST % above.'
                    : 'Not ticked: GST is added on top of the prices.'}
                  {selectedCustomerObj ? `\nRemembered for ${selectedCustomerObj.name}.` : ''}
                </Text>
              </View>
            </TouchableOpacity>
            )}

            {/* Grand Total Summary Box */}
            <View
              style={[
                styles.totalBox,
                { backgroundColor: colors.primarySoft, borderColor: colors.primary },
              ]}
            >
              <View>
                <Text style={[styles.totalLabel, { color: colors.textSecondary }]}>Grand Total:</Text>
                <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                  {items.filter((i) => i.name.trim()).length} line item(s) included
                </Text>
                {tax > 0 || discountVal > 0 ? (
                  <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                    ₹{round2(subtotal).toLocaleString('en-IN')}
                    {discountVal > 0 ? ` − discount ₹${formatIndianAmount(round2(discountVal))}` : ''}
                    {tax > 0 ? ` + GST ₹${formatIndianAmount(round2(tax))}` : ''}
                  </Text>
                ) : null}
              </View>
              <Text style={[styles.totalValue, { color: colors.primary }]}>
                ₹ {grandTotal.toLocaleString('en-IN')}
              </Text>
            </View>

            {/* Optional Print / Web link */}
            <TouchableOpacity
              onPress={openGstInvoice}
              style={[styles.externalLinkBtn, { backgroundColor: colors.primarySoft }]}
            >
              <Text style={{ fontSize: 12, color: colors.primary, textAlign: 'center' }}>
                🧾 Need a full GST invoice (CGST/SGST, bank details)? Open GST Invoice ›
              </Text>
            </TouchableOpacity>

            <View style={{ height: 24 }} />
          </ScrollView>

          {/* Action Row - Requirement 1: Primary action stores data without download */}
          <View style={[styles.actionRow, { borderTopColor: colors.border }]}>
            <TouchableOpacity
              style={[styles.cancelBtn, { backgroundColor: colors.surfaceSecondary }]}
              onPress={onClose}
              disabled={isSubmitting}
            >
              <Text style={[styles.cancelBtnText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>

            {/* Optional Print Button */}
            <TouchableOpacity
              style={[
                styles.secondaryPrintBtn,
                { backgroundColor: colors.surfaceSecondary, borderColor: colors.border },
              ]}
              onPress={() => handleSaveInvoice(true)}
              disabled={isSubmitting}
            >
              <Text style={[styles.secondaryPrintBtnText, { color: colors.primary }]}>
                🖨️ Save & Print
              </Text>
            </TouchableOpacity>

            {/* Main Primary Action: Store the Data */}
            <TouchableOpacity
              style={[
                styles.generateBtn,
                { backgroundColor: colors.primary },
                isSubmitting && { opacity: 0.6 },
              ]}
              onPress={() => handleSaveInvoice(false)}
              disabled={isSubmitting}
            >
              <Text style={styles.generateBtnText}>
                {isSubmitting ? 'Saving...' : editInvoice ? '💾 Update Invoice' : '💾 Save Invoice'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalContent: {
    maxHeight: '94%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 16,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  modalSub: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    padding: 6,
  },
  scrollBody: {
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  fieldGroup: {
    marginBottom: 12,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    minHeight: 44,
    marginBottom: 4,
  },
  customerSelectContainer: {
    marginBottom: 14,
  },
  openDropdownBtn: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  openDropdownBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  selectedCustomerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 8,
    gap: 8,
  },
  selectedCustomerLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 2,
  },
  selectedCustomerName: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  selectedCustomerPlace: {
    fontSize: 12,
    fontWeight: '600',
  },
  selectedCustomerPhone: {
    fontSize: 12,
    marginTop: 2,
  },
  changeCustomerBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  changeCustomerBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  clearCustomerBtn: {
    padding: 8,
  },
  dropdownBox: {
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 6,
    padding: 8,
  },
  dropdownSearchInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    marginBottom: 8,
  },
  dropdownScrollView: {
    maxHeight: 180,
  },
  dropdownItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dropdownItemName: {
    fontSize: 14,
    fontWeight: '600',
  },
  dropdownItemPlace: {
    fontSize: 11,
  },
  dropdownItemPhone: {
    fontSize: 12,
    marginTop: 2,
  },
  dropdownEmptyState: {
    padding: 16,
    alignItems: 'center',
  },
  dropdownEmptyText: {
    fontSize: 12,
    textAlign: 'center',
  },
  sectionDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 12,
  },
  itemsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: 'bold',
  },
  addItemBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  addItemBtnText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 12,
  },
  itemCard: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 10,
  },
  itemNumber: {
    fontSize: 12,
    fontWeight: '600',
  },
  includeTaxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 12,
  },
  totalBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    marginTop: 10,
    marginBottom: 14,
  },
  totalLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  totalValue: {
    fontSize: 22,
    fontWeight: 'bold',
  },
  externalLinkBtn: {
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#F0F4F8',
    marginBottom: 10,
  },
  actionRow: {
    flexDirection: 'row',
    padding: 16,
    borderTopWidth: 1,
    gap: 10,
  },
  cancelBtn: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontWeight: '600',
    fontSize: 13,
  },
  secondaryPrintBtn: {
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryPrintBtnText: {
    fontWeight: '700',
    fontSize: 13,
  },
  generateBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  generateBtnText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
  },
});
