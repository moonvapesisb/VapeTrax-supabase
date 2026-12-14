import { financeAccessScope, financeAccountClass, isBankGroupAccount, isBankGroupTotalHost, type BankGroupDerivation } from './financeCore';
import { karachiDateKey } from './expensePeriod';
import { isLegacyAllowanceSale } from './customerLedger';

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface DashboardFinanceTotals {
  cash: number; online: number; cashOnline: number;
  receivableAccounts: number; payableAccounts: number;
  // Back-compatible own-shop aliases.
  ownCash: number; ownOnline: number; ownCashOnline: number;
  ownReceivableAccounts: number; ownPayableAccounts: number;
  bankGroup: BankGroupDerivation | null;
}

type AccountLike = {
  id: string; ownerShopId?: string; type?: string; name?: string;
  accountClass?: string | null; shareScope?: string | null; accessScope?: string | null; bankName?: string | null;
  bankGroupKey?: string | null; bankGroupTotalShopId?: string | null;
  balance?: number; isArchived?: boolean;
};
type SummaryAccountLike = {
  id: string; balance?: number;
  bankGroupKey?: string | null; bankGroupTotalShopId?: string | null;
};
type SummaryLike = {
  shopId: string; shopName?: string;
  accounts?: SummaryAccountLike[];
};

/**
 * Dashboard finance totals are strictly the signed-in shop's own accounts.
 * Linked/other-shop summaries are otherwise ignored: a shared account owned
 * by another shop is not this shop's money, while a shared account owned by
 * this shop counts once. Bank-group (Askari): Online/Cash+Online use only
 * this shop's own Askari share. When this shop is the total host
 * (Hostelcity), bankGroup carries the separate combined total
 * (own + other share) for bank-statement reconciliation only — it is
 * never added into Online. A non-host shop gets no combined figure.
 * Cashier view is Shop Cash only and excludes owner/admin-only accounts even
 * if a previous admin login left them in the local cache.
 */
export function computeDashboardFinanceTotals(
  accounts: ReadonlyArray<AccountLike>,
  linkedSummaries: ReadonlyArray<SummaryLike>,
  ownShopId: string,
  isAdmin = true,
): DashboardFinanceTotals {
  const t: DashboardFinanceTotals = {
    cash: 0, online: 0, cashOnline: 0, receivableAccounts: 0, payableAccounts: 0,
    ownCash: 0, ownOnline: 0, ownCashOnline: 0, ownReceivableAccounts: 0, ownPayableAccounts: 0,
    bankGroup: null,
  };
  let ownGroupAccount: AccountLike | null = null;
  const seen = new Set<string>();
  for (const acc of accounts) {
    if (!acc.id || acc.isArchived || seen.has(acc.id) || acc.ownerShopId !== ownShopId) continue;
    if (!isAdmin && (acc.type !== 'shopCash' ||
      financeAccessScope({ type: acc.type || '', name: acc.name || '', bankName: acc.bankName, accessScope: acc.accessScope }) === 'adminOnly')) continue;
    seen.add(acc.id);
    if (isAdmin && isBankGroupAccount(acc) && !ownGroupAccount) ownGroupAccount = acc;
    const bal = Math.round(num(acc.balance));
    const cls = financeAccountClass(acc as any);
    if (cls === 'cash') t.cash += bal;
    else if (cls === 'online') t.online += bal;
    else if (cls === 'otherCurrentAsset') t.receivableAccounts += bal;
    else if (cls === 'currentLiability') t.payableAccounts += Math.abs(bal);
  }
  if (isAdmin && ownGroupAccount && isBankGroupTotalHost(ownGroupAccount, ownShopId)) {
    for (const summary of linkedSummaries) {
      if (!summary.shopId || summary.shopId === ownShopId) continue;
      const other = (summary.accounts ?? []).find((a) =>
        isBankGroupAccount(a) &&
        String(a.bankGroupKey) === String(ownGroupAccount!.bankGroupKey) &&
        String(a.bankGroupTotalShopId || '') === ownShopId);
      if (!other) continue;
      const ownShare = Math.round(num(ownGroupAccount.balance));
      const otherShare = Math.round(num(other.balance));
      t.bankGroup = {
        groupKey: String(ownGroupAccount.bankGroupKey),
        ownShare,
        otherShare,
        total: ownShare + otherShare,
        otherShopName: summary.shopName || 'Other shop',
        isTotalHost: true,
      };
      break;
    }
  }
  t.cashOnline = t.cash + t.online;
  t.ownCash = t.cash; t.ownOnline = t.online; t.ownCashOnline = t.cashOnline;
  t.ownReceivableAccounts = t.receivableAccounts; t.ownPayableAccounts = t.payableAccounts;
  return t;
}

export type DashboardTrendPeriod = 'daily' | 'weekly' | 'monthly' | 'custom';
export interface DashboardTrendBucket {
  key: string; label: string;
  revenue: number; cash: number; online: number; credit: number; returns: number;
  transactions: number; returnTransactions: number; distinctCustomers: number;
}
export interface DashboardTrendResult {
  buckets: DashboardTrendBucket[];
  totals: Omit<DashboardTrendBucket, 'key' | 'label' | 'distinctCustomers'> & { distinctCustomers: number };
  excludedLegacy: number;
}

const pktParts = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
  };
};
const dateKeyLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDaysKey = (key: string, days: number) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-GB', {
  timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
});
const hourLabel = (hour: number) => {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h = hour % 12 || 12;
  return `${h} ${suffix}`;
};
const splitOf = (sale: any) => {
  let s = sale?.splitAmounts;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = null; } }
  return { cash: num(s?.cash), online: num(s?.online), credit: num(s?.credit) };
};
const customerKey = (sale: any) => {
  const id = String(sale?.customerId || '').trim();
  if (id) return `id:${id}`;
  const name = String(sale?.customerName || sale?.customer_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return name ? `name:${name}` : '';
};

export function buildDashboardTrend(
  sales: ReadonlyArray<any>,
  period: DashboardTrendPeriod,
  start: Date,
  end: Date,
): DashboardTrendResult {
  const buckets: DashboardTrendBucket[] = [];
  const byKey = new Map<string, DashboardTrendBucket>();
  const customersByBucket = new Map<string, Set<string>>();
  const allCustomers = new Set<string>();

  if (period === 'daily') {
    for (let hour = 0; hour < 24; hour++) {
      const key = `h${hour}`;
      const bucket = { key, label: hourLabel(hour), revenue: 0, cash: 0, online: 0, credit: 0, returns: 0, transactions: 0, returnTransactions: 0, distinctCustomers: 0 };
      buckets.push(bucket); byKey.set(key, bucket); customersByBucket.set(key, new Set());
    }
  } else {
    let key = dateKeyLocal(start);
    const endKey = dateKeyLocal(end);
    for (let i = 0; i < 366 && key <= endKey; i++, key = addDaysKey(key, 1)) {
      const bucket = { key, label: dayLabel(key), revenue: 0, cash: 0, online: 0, credit: 0, returns: 0, transactions: 0, returnTransactions: 0, distinctCustomers: 0 };
      buckets.push(bucket); byKey.set(key, bucket); customersByBucket.set(key, new Set());
    }
  }

  let excludedLegacy = 0;
  for (const sale of sales) {
    if (isLegacyAllowanceSale(sale)) { excludedLegacy++; continue; }
    const when = new Date(sale?.saleDate || sale?.createdAt || sale?.saleDateClient);
    if (Number.isNaN(when.getTime())) continue;
    const pkt = pktParts(when);
    const bucket = byKey.get(period === 'daily' ? `h${pkt.hour}` : pkt.date);
    if (!bucket) continue;
    const method = String(sale?.paymentMethod || '').trim().toLowerCase();
    const amount = num(sale?.totalAmount);
    if (method === 'return') {
      const value = -Math.abs(amount);
      bucket.revenue = round2(bucket.revenue + value);
      bucket.returns = round2(bucket.returns + value);
      bucket.returnTransactions++;
      continue;
    }
    bucket.revenue = round2(bucket.revenue + amount);
    bucket.transactions++;
    if (method === 'cash') bucket.cash = round2(bucket.cash + amount);
    else if (method === 'online') bucket.online = round2(bucket.online + amount);
    else if (method === 'credit') bucket.credit = round2(bucket.credit + amount);
    else if (method === 'split') {
      const split = splitOf(sale);
      bucket.cash = round2(bucket.cash + split.cash);
      bucket.online = round2(bucket.online + split.online);
      bucket.credit = round2(bucket.credit + split.credit);
    }
    const ck = customerKey(sale);
    if (ck) {
      customersByBucket.get(bucket.key)?.add(ck);
      allCustomers.add(ck);
    }
  }

  for (const bucket of buckets) bucket.distinctCustomers = customersByBucket.get(bucket.key)?.size || 0;
  const totals = buckets.reduce((acc, b) => ({
    revenue: round2(acc.revenue + b.revenue),
    cash: round2(acc.cash + b.cash),
    online: round2(acc.online + b.online),
    credit: round2(acc.credit + b.credit),
    returns: round2(acc.returns + b.returns),
    transactions: acc.transactions + b.transactions,
    returnTransactions: acc.returnTransactions + b.returnTransactions,
    distinctCustomers: allCustomers.size,
  }), { revenue: 0, cash: 0, online: 0, credit: 0, returns: 0, transactions: 0, returnTransactions: 0, distinctCustomers: 0 });

  return { buckets, totals, excludedLegacy };
}

import { getSalesCogs, getSaleItemCogs } from './finance';
import { parseSaleItems, saleItemLines, type SaleItemLine } from './saleItems';

export interface DashboardPeriodMetrics {
  grossSale: number; returns: number; returnCount: number; totalSale: number;
  cogs: number; grossProfit: number; grossProfitPercent: number;
  paidExpenses: number; billsIncurred: number; totalExpense: number; netProfit: number;
  cashSale: number; onlineSale: number; creditSale: number; excludedLegacy: number;
}

const isInventoryPurchaseCategory = (value: unknown) => {
  const category = String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return ['purchase', 'purchases', 'inventory purchase', 'stock purchase'].includes(category);
};
const saleCogs = (sale: any, products: any[]) =>
  sale?.totalCOGS != null && Number.isFinite(Number(sale.totalCOGS))
    ? num(sale.totalCOGS)
    : getSalesCogs([sale], products || []);

export function computeDashboardPeriodMetrics(params: {
  sales: ReadonlyArray<any>;
  expenses: ReadonlyArray<any>;
  bills?: ReadonlyArray<any>;
  inventoryExpenseIds?: ReadonlySet<string>;
  products?: any[];
  startDate: Date;
  endDate: Date;
}): DashboardPeriodMetrics {
  let grossSale = 0, returns = 0, returnCount = 0, cogs = 0;
  let cashSale = 0, onlineSale = 0, creditSale = 0, excludedLegacy = 0;
  for (const sale of params.sales || []) {
    if (isLegacyAllowanceSale(sale)) { excludedLegacy++; continue; }
    const method = String(sale?.paymentMethod || '').trim().toLowerCase();
    const amount = round2(num(sale?.totalAmount));
    const cost = round2(saleCogs(sale, params.products || []));
    if (method === 'return') {
      returns = round2(returns - Math.abs(amount));
      returnCount++;
      cogs = round2(cogs - Math.abs(cost));
      continue;
    }
    grossSale = round2(grossSale + amount);
    cogs = round2(cogs + cost);
    if (method === 'cash') cashSale = round2(cashSale + amount);
    else if (method === 'online') onlineSale = round2(onlineSale + amount);
    else if (method === 'credit') creditSale = round2(creditSale + amount);
    else if (method === 'split') {
      const split = splitOf(sale);
      cashSale = round2(cashSale + split.cash);
      onlineSale = round2(onlineSale + split.online);
      creditSale = round2(creditSale + split.credit);
    }
  }
  const totalSale = round2(grossSale + returns);
  const grossProfit = round2(totalSale - cogs);
  const grossProfitPercent = totalSale !== 0 ? round2((grossProfit / totalSale) * 100) : 0;

  let paidExpenses = 0;
  for (const expense of params.expenses || []) {
    if ((expense?.id && params.inventoryExpenseIds?.has(String(expense.id)))
      || isInventoryPurchaseCategory(expense?.category)) continue;
    paidExpenses = round2(paidExpenses + num(expense?.amount));
  }
  const startKey = dateKeyLocal(params.startDate);
  const endKey = dateKeyLocal(params.endDate);
  let billsIncurred = 0;
  for (const bill of params.bills || []) {
    const recognitionDate = karachiDateKey(bill?.expenseDate)
      || karachiDateKey(bill?.billDate) || '';
    if (bill?.kind !== 'expense' || bill?.status === 'void' || recognitionDate < startKey || recognitionDate > endKey) continue;
    billsIncurred = round2(billsIncurred + num(bill?.amount));
  }
  const totalExpense = round2(paidExpenses + billsIncurred);
  return {
    grossSale, returns, returnCount, totalSale, cogs, grossProfit, grossProfitPercent,
    paidExpenses, billsIncurred, totalExpense, netProfit: round2(grossProfit - totalExpense),
    cashSale, onlineSale, creditSale, excludedLegacy,
  };
}


export type DashboardTrendSeries = 'revenue' | 'cash' | 'online' | 'credit' | 'transactions' | 'distinctCustomers';
export const DASHBOARD_TREND_SERIES: Array<{ key: DashboardTrendSeries; label: string }> = [
  { key: 'revenue', label: 'Sale' },
  { key: 'cash', label: 'Cash' },
  { key: 'online', label: 'Online' },
  { key: 'credit', label: 'Credit' },
  { key: 'transactions', label: 'Transactions' },
  { key: 'distinctCustomers', label: 'Customers' },
];

export interface DashboardSaleDetailItem extends SaleItemLine { cogs: number; profit: number }
export interface DashboardSaleDetail {
  id: string; bucketKey: string; date: Date; receipt: string;
  customerId: string | null; customerName: string | null;
  paymentMethod: string; split: { cash: number; online: number; credit: number };
  total: number; cogs: number; profit: number; isReturn: boolean; isCredit: boolean;
  items: DashboardSaleDetailItem[];
}

/** Receipts behind each trend bucket, using the exact trend bucket rules. */
export function buildDashboardSaleDetails(
  sales: ReadonlyArray<any>,
  period: DashboardTrendPeriod,
  products: any[] = [],
): Map<string, DashboardSaleDetail[]> {
  const byBucket = new Map<string, DashboardSaleDetail[]>();
  for (const sale of sales || []) {
    if (isLegacyAllowanceSale(sale)) continue;
    const date = new Date(sale?.saleDate || sale?.createdAt || sale?.saleDateClient);
    if (Number.isNaN(date.getTime())) continue;
    const pkt = pktParts(date);
    const bucketKey = period === 'daily' ? `h${pkt.hour}` : pkt.date;
    const method = String(sale?.paymentMethod || '').trim().toLowerCase();
    const isReturn = method === 'return';
    const sign = isReturn ? -1 : 1;
    const total = round2(sign * Math.abs(num(sale?.totalAmount)));
    const rawItems = parseSaleItems(sale?.items);
    const lines = saleItemLines(sale?.items);
    let itemCogs = lines.map((_, i) => Math.abs(num(getSaleItemCogs(rawItems[i], products))));
    const rawCogsTotal = itemCogs.reduce((a, b) => a + b, 0);
    const storedCogs = sale?.totalCOGS != null && Number.isFinite(Number(sale.totalCOGS))
      ? Math.abs(num(sale.totalCOGS)) : null;
    if (storedCogs != null && lines.length) {
      if (rawCogsTotal > 0) itemCogs = itemCogs.map(v => round2(v * storedCogs / rawCogsTotal));
      else {
        const lineTotalSum = lines.reduce((a, l) => a + Math.abs(l.lineTotal), 0);
        itemCogs = lines.map(l => round2(storedCogs * (lineTotalSum ? Math.abs(l.lineTotal) / lineTotalSum : 1 / lines.length)));
      }
      const drift = round2(storedCogs - itemCogs.reduce((a, b) => a + b, 0));
      if (drift && itemCogs.length) itemCogs[itemCogs.length - 1] = round2(itemCogs[itemCogs.length - 1] + drift);
    }
    const cogs = round2(sign * (storedCogs ?? rawCogsTotal));
    const items = lines.map((line, i) => {
      const lineTotal = round2(sign * Math.abs(line.lineTotal));
      const lineCogs = round2(sign * Math.abs(itemCogs[i] || 0));
      return { ...line, unitPrice: round2(sign * Math.abs(line.unitPrice)), lineTotal, cogs: lineCogs, profit: round2(lineTotal - lineCogs) };
    });
    const split = splitOf(sale);
    const detail: DashboardSaleDetail = {
      id: String(sale?.id || `${bucketKey}-${date.getTime()}-${total}`),
      bucketKey, date,
      receipt: `#${String(sale?.id || '').slice(-6).toUpperCase() || '—'}`,
      customerId: sale?.customerId ? String(sale.customerId) : null,
      customerName: sale?.customerName ? String(sale.customerName) : null,
      paymentMethod: method || 'other', split, total, cogs,
      profit: round2(total - cogs), isReturn,
      isCredit: method === 'credit' || split.credit > 0, items,
    };
    const list = byBucket.get(bucketKey) || [];
    list.push(detail); byBucket.set(bucketKey, list);
  }
  for (const list of byBucket.values()) list.sort((a, b) => b.date.getTime() - a.date.getTime());
  return byBucket;
}
