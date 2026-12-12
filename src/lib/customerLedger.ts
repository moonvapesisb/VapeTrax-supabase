/** Pure helpers: complete customer ledger + employee monthly allowance.
 *
 * Customer ledger (mirror of Vendor Ledger): every sale to the customer is
 * a debit (what they got, item by item); cash/online part is an immediate
 * credit (paid on the spot), credit part stays in the running balance.
 * Manual credit rows: 'given' = debit, 'taken' = payment credit.
 *
 * Employee allowance (Sabtain / Talha): per shop, per calendar month
 * (Asia/Karachi). Usage is derived from the employee customer's
 * credit/split receipts (refill/full-bottle ml + coil pieces) plus manual
 * usage entries recorded by admin (coil handed over outside a sale,
 * corrections). Allowance tracking never changes the credit balance by
 * itself: within-allowance vs over-allowance is shown separately and the
 * over-allowance part remains ordinary credit owed. */
import { saleItemLines, creditAmountOfSale, type SaleItemLine } from './saleItems';

const num = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** yyyy-MM-dd in Asia/Karachi, whatever the device timezone is. */
export function pktDayKey(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export const pktMonthKey = (d: Date) => pktDayKey(d).slice(0, 7);

// ---------------------------------------------------------------- ledger
export interface CustomerLedgerLine {
  id: string;
  date: Date;
  dayKey: string;
  label: string;
  kind: 'sale' | 'manualGiven' | 'payment';
  items: SaleItemLine[];
  debit: number;   // got / credit taken
  credit: number;  // paid (on the spot or later payment)
  balance: number; // running, chronological
  mlUsed: number;
  receiptId: string | null;
  manualCreditId: string | null;
  paymentMethod: string | null;
}

/** sales/manualCredits rows carry _date (Date) resolved by the caller. */
export function buildCustomerLedger(sales: any[], manualCredits: any[]): CustomerLedgerLine[] {
  const raw: Array<Omit<CustomerLedgerLine, 'balance'>> = [];
  for (const s of sales || []) {
    if (s.paymentMethod === 'return') continue;
    const date = s._date instanceof Date ? s._date : new Date(s.saleDate || 0);
    const total = num(s.totalAmount);
    const creditPart = creditAmountOfSale(s);
    const items = saleItemLines(s.items);
    raw.push({
      id: `sale:${s.id}`, date, dayKey: pktDayKey(date),
      label: `Receipt #${String(s.id || '').slice(-6).toUpperCase()} · ${s.paymentMethod || 'sale'}${creditPart > 0 && creditPart < total ? ` (credit ${creditPart})` : ''}`,
      kind: 'sale', items,
      debit: total, credit: round2(total - creditPart),
      mlUsed: round2(items.reduce((a, i) => a + (i.ml || 0), 0)),
      receiptId: s.id ? String(s.id) : null, manualCreditId: null,
      paymentMethod: s.paymentMethod || null,
    });
  }
  for (const c of manualCredits || []) {
    const date = c._date instanceof Date ? c._date : new Date(c.createdAt || 0);
    const taken = c.transactionType === 'taken';
    raw.push({
      id: `credit:${c.id}`, date, dayKey: pktDayKey(date),
      label: c.description || (taken ? 'Credit payment received' : 'Manual credit given (no item detail)'),
      kind: taken ? 'payment' : 'manualGiven', items: [],
      debit: taken ? 0 : Math.abs(num(c.amount)),
      credit: taken ? Math.abs(num(c.amount)) : 0,
      mlUsed: 0, receiptId: null, manualCreditId: String(c.id),
      paymentMethod: c.paymentMethod || null,
    });
  }
  raw.sort((a, b) => a.date.getTime() - b.date.getTime());
  let balance = 0;
  return raw.map(l => { balance = round2(balance + l.debit - l.credit); return { ...l, balance }; });
}

export interface CustomerSummary {
  customerId: string; name: string; phone: string | null;
  totalTaken: number; totalPaid: number; balance: number;
  lastActivity: Date | null; isEmployee: boolean;
}

export function summarizeCustomer(
  customer: any, lines: CustomerLedgerLine[], isEmployee: boolean,
): CustomerSummary {
  return {
    customerId: String(customer.id), name: String(customer.name || ''),
    phone: customer.phone || null,
    totalTaken: round2(lines.reduce((a, l) => a + l.debit, 0)),
    totalPaid: round2(lines.reduce((a, l) => a + l.credit, 0)),
    balance: lines.length ? lines[lines.length - 1].balance : 0,
    lastActivity: lines.length ? lines[lines.length - 1].date : null,
    isEmployee,
  };
}

// ------------------------------------------------------------- allowance
export type CoilBenefitType = 'free' | 'discounted' | 'none';

export interface AllowanceProfile {
  id: string; shopId: string; customerId: string; employeeName: string;
  /** Shared identity across both shops, e.g. 'sabtain' / 'talha'. */
  employeeKey: string;
  /** True when an employee code is set (hash itself never leaves the DB). */
  codeSet?: boolean;
  monthlyMlAllowance: number;
  coilBenefitType: CoilBenefitType;
  coilMonthlyLimit: number;
  coilPrice: number; // payable per benefit coil (0 free, 500 Talha)
  isActive: boolean; notes: string | null;
  /** warn_record (default): record overuse as amount owed. block: refuse. */
  overuseMode?: 'warn_record' | 'block';
}

export interface ManualUsage {
  id: string; allowanceId: string; customerId: string;
  usageDate: string; // yyyy-MM-dd
  kind: 'ml' | 'coil';
  quantity: number; // ml or coils
  productId?: string | null;
  productName: string | null;
  stockDeducted?: boolean;
  amountPayable: number;
  /** Non-cash Employee Allowance expense at cost (0 if cost missing). */
  allowanceExpenseAmount?: number;
  costMissing?: boolean;
  note: string | null;
}

/**
 * Employee Allowance expense at COST only (user 12 Dec 2026), never
 * sale price. ml within allowance x unitCostPerMl; free coil = full
 * costPrice; Talha coil = costPrice - coilPrice (650-500=150), floor
 * 0. Cost missing/zero => Rs 0 + costMissing flag, no fallback.
 */
export function allowanceExpenseFor(input: {
  kind: 'ml' | 'coil'; withinQuantity: number;
  unitCostPerMl?: number | null; costPrice?: number | null; coilPrice?: number;
}): { amount: number; costMissing: boolean } {
  const within = num(input.withinQuantity);
  if (within <= 0) return { amount: 0, costMissing: false };
  if (input.kind === 'ml') {
    if (!(num(input.unitCostPerMl) > 0)) return { amount: 0, costMissing: true };
    return { amount: round2(within * num(input.unitCostPerMl)), costMissing: false };
  }
  if (!(num(input.costPrice) > 0)) return { amount: 0, costMissing: true };
  return {
    amount: round2(within * Math.max(0, num(input.costPrice) - num(input.coilPrice))),
    costMissing: false,
  };
}

/** One-click presets the user asked for. Admin still confirms/creates. */
export const ALLOWANCE_PRESETS: Record<string, {
  match: RegExp; label: string; employeeKey: string;
  monthlyMlAllowance: number; coilBenefitType: CoilBenefitType;
  coilMonthlyLimit: number; coilPrice: number;
}> = {
  sabtain: {
    match: /sabtain/i, employeeKey: 'sabtain', label: 'Sabtain — 20ml/month + 1 free coil/month',
    monthlyMlAllowance: 20, coilBenefitType: 'free', coilMonthlyLimit: 1, coilPrice: 0,
  },
  talha: {
    match: /talha/i, employeeKey: 'talha', label: 'Talha — 20ml/month + 1 coil for Rs 500/month',
    monthlyMlAllowance: 20, coilBenefitType: 'discounted', coilMonthlyLimit: 1, coilPrice: 500,
  },
};

/** Coil detection: stored category, else product category by id, else name.
 * Receipts written before category was stored on items need the fallback. */
export function isCoilLine(
  line: SaleItemLine, productCategoryById?: Map<string, string>,
): boolean {
  const cat = (line.category || (line.productId ? productCategoryById?.get(line.productId) : '') || '')
    .toLowerCase();
  if (cat === 'coil' || cat === 'coils') return true;
  if (cat) return false;
  return /\bcoil\b|\bpod\b|\bcart\b/i.test(line.name);
}

export interface AllowanceEntry {
  id: string; date: Date; dayKey: string;
  source: 'receipt' | 'manual';
  label: string;
  items: SaleItemLine[];
  ml: number; coils: number;
  /** ml/coils counted inside the monthly allowance on this entry. */
  mlWithin: number; coilsWithin: number;
  amountPayable: number; // Talha coil 500 / manual amount / overuse value
  allowanceExpenseAmount: number; // non-cash expense at cost (manual entries)
  costMissing: boolean;
  manualUsageId: string | null;
}

export interface AllowanceMonth {
  monthKey: string;
  mlUsed: number; mlAllowance: number; mlRemaining: number; mlOver: number;
  /** Value of within-allowance ml at actual receipt prices (benefit value). */
  mlWithinValue: number;
  /** Value of over-allowance ml at actual receipt prices (still owed). */
  mlOverValue: number;
  coilsUsed: number; coilLimit: number; coilsRemaining: number; coilsOver: number;
  coilPayable: number; // benefit coils taken x coilPrice (+ manual amounts)
  totalPayable: number; // coilPayable + mlOverValue + manual ml amounts
  allowanceExpenseTotal: number; // non-cash Employee Allowance expense at cost
  costMissingCount: number;
  entries: AllowanceEntry[]; // chronological
}

/**
 * Monthly allowance usage for one employee. Derived usage counts only
 * credit/split receipts of that customer (allowance taken on credit);
 * cash purchases are the employee's own money, not allowance. Entries are
 * walked chronologically so within/over split is exact even when one
 * receipt crosses the limit.
 */
export function computeAllowanceMonth(
  profile: AllowanceProfile,
  sales: any[],
  manualUsage: ManualUsage[],
  monthKey: string,
  productCategoryById?: Map<string, string>,
): AllowanceMonth {
  type Raw = Omit<AllowanceEntry, 'mlWithin' | 'coilsWithin' | 'amountPayable'> & {
    mlValuePerMl: number; manualAmount: number;
  };
  const raw: Raw[] = [];
  for (const s of sales || []) {
    if (creditAmountOfSale(s) <= 0) continue;
    const date = s._date instanceof Date ? s._date : new Date(s.saleDate || 0);
    if (pktMonthKey(date) !== monthKey) continue;
    const items = saleItemLines(s.items);
    const ml = round2(items.reduce((a, i) => a + (i.ml || 0), 0));
    const coils = items.filter(i => isCoilLine(i, productCategoryById))
      .reduce((a, i) => a + i.quantity, 0);
    if (ml <= 0 && coils <= 0) continue;
    // Receipt price per ml from the ml lines only (refill Rs/ml or bottle).
    const mlLines = items.filter(i => (i.ml || 0) > 0);
    const mlValue = mlLines.reduce((a, i) => a + i.lineTotal, 0);
    raw.push({
      id: `sale:${s.id}`, date, dayKey: pktDayKey(date), source: 'receipt',
      label: `Receipt #${String(s.id || '').slice(-6).toUpperCase()}`,
      items, ml, coils, manualUsageId: null,
      allowanceExpenseAmount: 0, costMissing: false,
      mlValuePerMl: ml > 0 ? mlValue / ml : 0, manualAmount: 0,
    });
  }
  for (const u of manualUsage || []) {
    if (String(u.usageDate).slice(0, 7) !== monthKey) continue;
    const date = new Date(`${u.usageDate}T12:00:00+05:00`);
    raw.push({
      id: `usage:${u.id}`, date, dayKey: String(u.usageDate).slice(0, 10),
      source: 'manual',
      label: u.note || (u.kind === 'coil'
        ? `Coil given${u.productName ? ` — ${u.productName}` : ''} (manual)`
        : `Refill ${u.quantity}ml${u.productName ? ` — ${u.productName}` : ''} (manual)`),
      items: [], allowanceExpenseAmount: num(u.allowanceExpenseAmount),
      costMissing: !!u.costMissing,
      ml: u.kind === 'ml' ? num(u.quantity) : 0,
      coils: u.kind === 'coil' ? num(u.quantity) : 0,
      manualUsageId: String(u.id), mlValuePerMl: 0,
      manualAmount: num(u.amountPayable),
    });
  }
  raw.sort((a, b) => a.date.getTime() - b.date.getTime());

  const mlAllowance = num(profile.monthlyMlAllowance);
  const coilLimit = profile.coilBenefitType === 'none' ? 0 : num(profile.coilMonthlyLimit);
  let mlSoFar = 0, coilsSoFar = 0;
  let mlWithinValue = 0, mlOverValue = 0, coilPayable = 0, manualMlPayable = 0;
  const entries: AllowanceEntry[] = raw.map(r => {
    const mlWithin = round2(Math.max(0, Math.min(r.ml, mlAllowance - mlSoFar)));
    const mlOverHere = round2(r.ml - mlWithin);
    const coilsWithin = Math.max(0, Math.min(r.coils, coilLimit - coilsSoFar));
    mlSoFar = round2(mlSoFar + r.ml);
    coilsSoFar += r.coils;
    mlWithinValue = round2(mlWithinValue + mlWithin * r.mlValuePerMl);
    const overValueHere = round2(mlOverHere * r.mlValuePerMl);
    mlOverValue = round2(mlOverValue + overValueHere);
    // Benefit coils: free = 0, discounted = coilPrice each (Talha 500).
    // Manual entries carry their own amount (admin entered it).
    let payableHere = overValueHere;
    if (r.source === 'manual') {
      payableHere = round2(payableHere + r.manualAmount);
      if (r.ml > 0) manualMlPayable = round2(manualMlPayable + r.manualAmount);
      else coilPayable = round2(coilPayable + r.manualAmount);
    } else if (coilsWithin > 0) {
      const coilAmt = round2(coilsWithin * num(profile.coilPrice));
      coilPayable = round2(coilPayable + coilAmt);
      payableHere = round2(payableHere + coilAmt);
    }
    const { mlValuePerMl: _v, manualAmount: _m, ...entry } = r;
    return { ...entry, mlWithin, coilsWithin, amountPayable: payableHere };
  });

  return {
    monthKey,
    mlUsed: mlSoFar, mlAllowance,
    mlRemaining: round2(Math.max(0, mlAllowance - mlSoFar)),
    mlOver: round2(Math.max(0, mlSoFar - mlAllowance)),
    mlWithinValue, mlOverValue,
    coilsUsed: coilsSoFar, coilLimit,
    coilsRemaining: Math.max(0, coilLimit - coilsSoFar),
    coilsOver: Math.max(0, coilsSoFar - coilLimit),
    coilPayable,
    allowanceExpenseTotal: round2(entries.reduce((a, e) => a + e.allowanceExpenseAmount, 0)),
    costMissingCount: entries.filter(e => e.costMissing).length,
    totalPayable: round2(coilPayable + mlOverValue + manualMlPayable),
    entries,
  };
}

/** Cart warning check for POS: would this cart push the employee over? */
export function allowanceCartWarning(
  month: AllowanceMonth,
  cartMl: number,
  cartCoils: number,
): string | null {
  const parts: string[] = [];
  if (cartMl > 0 && month.mlUsed + cartMl > month.mlAllowance) {
    parts.push(
      `ml allowance: used ${month.mlUsed}/${month.mlAllowance}ml this month, ` +
      `cart adds ${round2(cartMl)}ml — ${round2(month.mlUsed + cartMl - month.mlAllowance)}ml over allowance (stays as credit owed)`);
  }
  if (cartCoils > 0 && month.coilsUsed + cartCoils > month.coilLimit) {
    parts.push(
      `coil benefit: used ${month.coilsUsed}/${month.coilLimit} this month, ` +
      `cart adds ${cartCoils} coil(s) — extra coil is not on benefit`);
  }
  return parts.length ? parts.join(' · ') : null;
}

/** Historical allowance entered as Rs 1 credit sale (old method). Cleanup:
 * delete it in Sales History (reverses stock + credit), then re-enter via
 * employee code as allowance usage if it belongs to the current month.
 * Never auto-deleted. */
export function isLegacyAllowanceSale(sale: any): boolean {
  return !!sale && sale.paymentMethod === 'credit' && num(sale.totalAmount) <= 1;
}
