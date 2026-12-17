/** Pure helpers: sale item lines + credit/customer usage aggregation.
 * Sale items live as JSON on the sale row: {productId, productName, category,
 * quantity, unitPrice, totalPrice, saleType: regular|refill|full_bottle,
 * refillAmount (ml per refill), bottleSize (ml)}. Credit sales link to a
 * customer via sales.customerId; manual credit rows (credits table) carry no
 * item detail, so item usage is derived from credit/split sales. */

export interface SaleItemLine {
  productId: string | null;
  name: string;
  /** Product category when stored on the item (coil/device/e-liquid); older
   * receipts may not carry it — callers fall back to product lookup/name. */
  category: string | null;
  saleType: string;
  quantity: number;
  refillAmount: number | null;
  bottleSize: number | null;
  unitPrice: number;
  lineTotal: number;
  /** ml consumed (refill/full bottle), else null. */
  ml: number | null;
  qtyLabel: string;
}

const num = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export function parseSaleItems(items: any): any[] {
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') {
    try { const p = JSON.parse(items); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
}

export function saleItemLines(items: any): SaleItemLine[] {
  return parseSaleItems(items).map((it: any) => {
    const quantity = num(it?.quantity) || 1;
    const unitPrice = num(it?.unitPrice ?? it?.price);
    const lineTotal = it?.totalPrice != null ? num(it.totalPrice) : round2(unitPrice * quantity);
    const saleType = String(it?.saleType || 'regular');
    const refillAmount = it?.refillAmount != null ? num(it.refillAmount) : null;
    const bottleSize = it?.bottleSize != null ? num(it.bottleSize) : null;
    let ml: number | null = null;
    let qtyLabel = `${quantity} pc`;
    if (saleType === 'refill' && refillAmount) {
      ml = round2(refillAmount * quantity);
      qtyLabel = quantity > 1 ? `${refillAmount}ml x ${quantity} (${ml}ml)` : `${ml}ml refill`;
    } else if (saleType === 'full_bottle') {
      ml = bottleSize ? round2(bottleSize * quantity) : null;
      qtyLabel = `${quantity} bottle${quantity > 1 ? 's' : ''}${bottleSize ? ` (${bottleSize}ml)` : ''}`;
    }
    return {
      productId: it?.productId ? String(it.productId) : null,
      name: String(it?.productName || it?.name || 'Item'),
      category: it?.category ? String(it.category) : null,
      saleType, quantity, refillAmount, bottleSize,
      unitPrice, lineTotal, ml, qtyLabel,
    };
  });
}

export function parseSplit(splitAmounts: any): { cash: number; online: number; credit: number } {
  let s = splitAmounts;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = null; } }
  return { cash: num(s?.cash), online: num(s?.online), credit: num(s?.credit) };
}

/** Credit (udhaar) portion of a sale: full total for credit, split.credit for split. */
export function creditAmountOfSale(sale: any): number {
  if (!sale) return 0;
  if (sale.paymentMethod === 'credit') return num(sale.totalAmount);
  if (sale.paymentMethod === 'split') return parseSplit(sale.splitAmounts).credit;
  return 0;
}

export interface CreditEntry {
  id: string;
  date: Date;
  kind: 'creditSale' | 'manualGiven' | 'payment' | 'waiver';
  amount: number; // credit taken (+) for given, paid amount for payment
  description: string;
  receiptId: string | null;
  items: SaleItemLine[];
  mlUsed: number;
  paymentMethod: string | null;
  actorName: string | null;
}

export interface CreditDay {
  dayKey: string; // yyyy-MM-dd (local)
  date: Date;
  entries: CreditEntry[];
  creditTaken: number;
  paid: number;
  waived: number;
  mlUsed: number;
  runningBalance: number; // after this day, chronological
}

const dayKeyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Build chronological credit entries from manual credit rows + credit/split
 * sales. A credit sale is the item-detail source; manual 'given' rows have no
 * items (legacy/manual udhaar). Payments are manual 'taken' rows.
 * Dates are resolved by the caller (toDisplayDate) and passed in as _date.
 */
export function buildCreditEntries(manualCredits: any[], sales: any[], customerName = ''): CreditEntry[] {
  const entries: CreditEntry[] = [];
  for (const s of sales || []) {
    const amount = creditAmountOfSale(s);
    if (amount <= 0) continue;
    const items = saleItemLines(s.items);
    entries.push({
      id: `sale:${s.id}`,
      date: s._date instanceof Date ? s._date : new Date(s.saleDate || 0),
      kind: 'creditSale',
      amount,
      description: `Receipt #${String(s.id || '').slice(-6).toUpperCase()}${s.paymentMethod === 'split' ? ' (split, credit part)' : ''}`,
      receiptId: s.id ? String(s.id) : null,
      items,
      mlUsed: round2(items.reduce((a, i) => a + (i.ml || 0), 0)),
      paymentMethod: s.paymentMethod || null,
      actorName: s.actorName || null,
    });
  }
  for (const c of manualCredits || []) {
    const taken = c.transactionType === 'taken'
      || c.transactionType === 'contraSettlement';
    const waiver = c.transactionType === 'waiver';
    entries.push({
      id: `credit:${c.id}`,
      date: c._date instanceof Date ? c._date : new Date(c.createdAt || 0),
      kind: waiver ? 'waiver' : taken ? 'payment' : 'manualGiven',
      amount: Math.abs(num(c.amount)),
      description: c.description || (waiver
        ? 'Credit waived / written off (non-cash, no account effect)'
        : taken ? 'Credit payment received' : 'Manual credit given (no item detail)'),
      receiptId: null,
      items: [],
      mlUsed: 0,
      paymentMethod: c.paymentMethod || null,
      actorName: c.actorName || null,
    });
  }
  void customerName;
  return entries.sort((a, b) => a.date.getTime() - b.date.getTime());
}

export function groupCreditByDay(entries: CreditEntry[]): CreditDay[] {
  const byDay = new Map<string, CreditDay>();
  let balance = 0;
  for (const e of [...entries].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const key = dayKeyOf(e.date);
    let day = byDay.get(key);
    if (!day) {
      day = { dayKey: key, date: e.date, entries: [], creditTaken: 0, paid: 0, waived: 0, mlUsed: 0, runningBalance: 0 };
      byDay.set(key, day);
    }
    day.entries.push(e);
    if (e.kind === 'payment') { day.paid = round2(day.paid + e.amount); balance = round2(balance - e.amount); }
    else if (e.kind === 'waiver') { day.waived = round2(day.waived + e.amount); balance = round2(balance - e.amount); }
    else { day.creditTaken = round2(day.creditTaken + e.amount); balance = round2(balance + e.amount); }
    day.mlUsed = round2(day.mlUsed + e.mlUsed);
    day.runningBalance = balance;
  }
  return [...byDay.values()].sort((a, b) => b.dayKey.localeCompare(a.dayKey)); // newest first for display
}

export interface CreditSummary {
  totalTaken: number; totalPaid: number; totalWaived: number; balance: number;
  monthTaken: number; monthPaid: number; monthWaived: number; monthMl: number; totalMl: number;
}

/** monthKey = yyyy-MM (local). Balance is all-time given minus paid. */
export function summarizeCredit(entries: CreditEntry[], monthKey: string): CreditSummary {
  const s: CreditSummary = { totalTaken: 0, totalPaid: 0, totalWaived: 0, balance: 0, monthTaken: 0, monthPaid: 0, monthWaived: 0, monthMl: 0, totalMl: 0 };
  for (const e of entries) {
    const inMonth = dayKeyOf(e.date).startsWith(monthKey);
    s.totalMl = round2(s.totalMl + e.mlUsed);
    if (inMonth) s.monthMl = round2(s.monthMl + e.mlUsed);
    if (e.kind === 'payment') {
      s.totalPaid = round2(s.totalPaid + e.amount);
      if (inMonth) s.monthPaid = round2(s.monthPaid + e.amount);
    } else if (e.kind === 'waiver') {
      s.totalWaived = round2(s.totalWaived + e.amount);
      if (inMonth) s.monthWaived = round2(s.monthWaived + e.amount);
    } else {
      s.totalTaken = round2(s.totalTaken + e.amount);
      if (inMonth) s.monthTaken = round2(s.monthTaken + e.amount);
    }
  }
  s.balance = round2(s.totalTaken - s.totalPaid - s.totalWaived);
  return s;
}

export const monthKeyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export type PaymentMethodKey = 'cash' | 'online' | 'credit' | 'split' | 'return' | 'other';

export interface PaymentBreakdown {
  totalCount: number;
  totalAmount: number;
  /** Receipt counts by paymentMethod — sums exactly to totalCount. */
  counts: Record<PaymentMethodKey, number>;
  /** Receipt totalAmount by paymentMethod — sums exactly to totalAmount. */
  amounts: Record<PaymentMethodKey, number>;
  /** Money received by tender: split parts distributed to cash/online/credit. */
  receivedCash: number;
  receivedOnline: number;
  creditAmount: number;
  /** Split receipts whose parts do not add to the receipt total (data gap). */
  splitUnallocated: number;
  /** Unknown paymentMethod values folded into 'other', e.g. 'card'. */
  otherMethods: string[];
}

const PAYMENT_KEYS: PaymentMethodKey[] = ['cash', 'online', 'credit', 'split', 'return', 'other'];

/**
 * Sales History payment breakdown. Every receipt is counted once under its
 * paymentMethod (unknown/missing values, e.g. legacy 'card', go to 'other'),
 * so counts and amounts always reconcile to the totals — the old cards
 * showed no Online count, leaving online receipts unaccounted.
 */
export function paymentBreakdown(sales: any[]): PaymentBreakdown {
  const counts = Object.fromEntries(PAYMENT_KEYS.map(k => [k, 0])) as Record<PaymentMethodKey, number>;
  const amounts = Object.fromEntries(PAYMENT_KEYS.map(k => [k, 0])) as Record<PaymentMethodKey, number>;
  const other = new Set<string>();
  let receivedCash = 0, receivedOnline = 0, creditAmount = 0, splitUnallocated = 0;
  for (const s of sales || []) {
    const raw = String(s?.paymentMethod || '').trim().toLowerCase();
    const key: PaymentMethodKey = (PAYMENT_KEYS as string[]).includes(raw) && raw !== 'other'
      ? (raw as PaymentMethodKey) : 'other';
    if (key === 'other') other.add(raw || '(blank)');
    const total = num(s?.totalAmount);
    counts[key] += 1;
    amounts[key] = round2(amounts[key] + total);
    if (key === 'cash') receivedCash += total;
    else if (key === 'online') receivedOnline += total;
    else if (key === 'credit') creditAmount += total;
    else if (key === 'split') {
      const parts = parseSplit(s?.splitAmounts);
      receivedCash += parts.cash;
      receivedOnline += parts.online;
      creditAmount += parts.credit;
      splitUnallocated += total - (parts.cash + parts.online + parts.credit);
    }
  }
  return {
    totalCount: (sales || []).length,
    totalAmount: round2(PAYMENT_KEYS.reduce((a, k) => a + amounts[k], 0)),
    counts, amounts,
    receivedCash: round2(receivedCash),
    receivedOnline: round2(receivedOnline),
    creditAmount: round2(creditAmount),
    splitUnallocated: round2(splitUnallocated),
    otherMethods: [...other].sort(),
  };
}
