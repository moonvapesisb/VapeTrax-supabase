import { financeAccountClass } from './financeCore';
import { isLegacyAllowanceSale } from './customerLedger';

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface DashboardFinanceTotals {
  ownCash: number; otherCash: number; cashTotal: number;
  ownOnline: number; otherOnline: number; onlineTotal: number;
  ownCashOnline: number; otherCashOnline: number; cashOnlineTotal: number;
  ownReceivableAccounts: number; otherReceivableAccounts: number; receivableAccountsTotal: number;
  ownPayableAccounts: number; otherPayableAccounts: number; payableAccountsTotal: number;
}

type AccountLike = {
  id: string; ownerShopId?: string; type?: string; name?: string;
  accountClass?: string | null; shareScope?: string | null;
  balance?: number; isArchived?: boolean;
};
type SummaryLike = {
  shopId: string; shopCashBalance?: number; primaryOnlineBalance?: number;
  accounts?: AccountLike[]; cashOnlineTotal?: number;
  otherCurrentAssetTotal?: number; currentLiabilityTotal?: number;
};

export function computeDashboardFinanceTotals(
  accounts: ReadonlyArray<AccountLike>,
  linkedSummaries: ReadonlyArray<SummaryLike>,
  ownShopId: string,
): DashboardFinanceTotals {
  const t: DashboardFinanceTotals = {
    ownCash: 0, otherCash: 0, cashTotal: 0,
    ownOnline: 0, otherOnline: 0, onlineTotal: 0,
    ownCashOnline: 0, otherCashOnline: 0, cashOnlineTotal: 0,
    ownReceivableAccounts: 0, otherReceivableAccounts: 0, receivableAccountsTotal: 0,
    ownPayableAccounts: 0, otherPayableAccounts: 0, payableAccountsTotal: 0,
  };
  const add = (side: 'own' | 'other', acc: AccountLike) => {
    const bal = Math.round(num(acc.balance));
    const cls = financeAccountClass(acc as any);
    if (cls === 'cash') t[side === 'own' ? 'ownCash' : 'otherCash'] += bal;
    else if (cls === 'online') t[side === 'own' ? 'ownOnline' : 'otherOnline'] += bal;
    else if (cls === 'otherCurrentAsset') t[side === 'own' ? 'ownReceivableAccounts' : 'otherReceivableAccounts'] += bal;
    else if (cls === 'currentLiability') t[side === 'own' ? 'ownPayableAccounts' : 'otherPayableAccounts'] += Math.abs(bal);
  };

  const seen = new Set<string>();
  const sharedOther: AccountLike[] = [];
  for (const acc of accounts) {
    if (!acc.id || acc.isArchived || seen.has(acc.id)) continue;
    seen.add(acc.id);
    if (acc.ownerShopId === ownShopId) add('own', acc);
    else if (acc.ownerShopId) sharedOther.push(acc);
  }

  const summarized = new Set<string>();
  for (const summary of linkedSummaries) {
    if (!summary.shopId || summary.shopId === ownShopId || summarized.has(summary.shopId)) continue;
    summarized.add(summary.shopId);
    if (summary.accounts?.length) {
      const ids = new Set<string>();
      for (const acc of summary.accounts) {
        if (!acc.id || ids.has(acc.id)) continue;
        ids.add(acc.id);
        add('other', acc);
      }
    } else {
      // Legacy summary: cash/primary are owner-attributed; add visible shared
      // secondary accounts once. Asset/liability totals come from summary.
      t.otherCash += Math.round(num(summary.shopCashBalance));
      t.otherOnline += Math.round(num(summary.primaryOnlineBalance));
      for (const acc of sharedOther.filter(a => a.ownerShopId === summary.shopId)) add('other', acc);
      if (summary.otherCurrentAssetTotal != null) {
        // Shared asset accounts above would double-count if also in total;
        // legacy summaries did not expose them, so prefer explicit total.
        t.otherReceivableAccounts = Math.round(num(summary.otherCurrentAssetTotal));
      }
      if (summary.currentLiabilityTotal != null) {
        t.otherPayableAccounts = Math.abs(Math.round(num(summary.currentLiabilityTotal)));
      }
    }
  }

  t.cashTotal = t.ownCash + t.otherCash;
  t.onlineTotal = t.ownOnline + t.otherOnline;
  t.ownCashOnline = t.ownCash + t.ownOnline;
  t.otherCashOnline = t.otherCash + t.otherOnline;
  t.cashOnlineTotal = t.cashTotal + t.onlineTotal;
  t.receivableAccountsTotal = t.ownReceivableAccounts + t.otherReceivableAccounts;
  t.payableAccountsTotal = t.ownPayableAccounts + t.otherPayableAccounts;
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

import { getSalesCogs } from './finance';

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
    const billDate = String(bill?.billDate || '').slice(0, 10);
    if (bill?.kind !== 'expense' || bill?.status === 'void' || billDate < startKey || billDate > endKey) continue;
    billsIncurred = round2(billsIncurred + num(bill?.amount));
  }
  const totalExpense = round2(paidExpenses + billsIncurred);
  return {
    grossSale, returns, returnCount, totalSale, cogs, grossProfit, grossProfitPercent,
    paidExpenses, billsIncurred, totalExpense, netProfit: round2(grossProfit - totalExpense),
    cashSale, onlineSale, creditSale, excludedLegacy,
  };
}
