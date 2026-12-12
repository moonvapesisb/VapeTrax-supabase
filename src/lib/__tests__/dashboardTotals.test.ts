import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardTrend, computeDashboardFinanceTotals } from '../dashboardTotals';

test('finance totals split cash online receivable payable without shared double count', () => {
  const totals = computeDashboardFinanceTotals([
    { id: 'c1', ownerShopId: 'own', type: 'shopCash', accountClass: 'cash', balance: 100 },
    { id: 'o1', ownerShopId: 'own', type: 'primaryOnline', accountClass: 'online', balance: 50 },
    { id: 'r1', ownerShopId: 'own', type: 'secondaryBank', accountClass: 'otherCurrentAsset', balance: 121600 },
    { id: 'shared', ownerShopId: 'other', type: 'secondaryBank', accountClass: 'online', shareScope: 'sharedLinked', balance: 4150 },
  ], [{
    shopId: 'other',
    accounts: [
      { id: 'c2', type: 'shopCash', accountClass: 'cash', balance: 200 },
      { id: 'shared', type: 'secondaryBank', accountClass: 'online', balance: 4150 },
      { id: 'p2', type: 'secondaryBank', accountClass: 'currentLiability', balance: -121600 },
    ],
  }], 'own');
  assert.equal(totals.cashTotal, 300);
  assert.equal(totals.onlineTotal, 4200);
  assert.equal(totals.cashOnlineTotal, 4500);
  assert.equal(totals.receivableAccountsTotal, 121600);
  assert.equal(totals.payableAccountsTotal, 121600);
  assert.equal(totals.otherCash, 200);
  assert.equal(totals.otherOnline, 4150);
});

const sale = (saleDate: string, totalAmount: number, paymentMethod = 'cash', extra: any = {}) =>
  ({ saleDate, totalAmount, paymentMethod, ...extra });

test('daily trend uses Pakistan hour buckets and distinct customers', () => {
  const result = buildDashboardTrend([
    sale('2026-12-12T05:15:00Z', 1000, 'cash', { customerId: 'a' }), // 10:15 PKT
    sale('2026-12-12T05:45:00Z', 500, 'split', { customerId: 'a', splitAmounts: { cash: 200, online: 300, credit: 0 } }),
    sale('2026-12-12T06:05:00Z', 700, 'credit', { customerName: 'Walk In' }),
    sale('2026-12-12T06:10:00Z', 300, 'cash'),
    sale('2026-12-12T06:20:00Z', -200, 'return'),
    sale('2026-12-12T06:25:00Z', 1, 'credit', { customerId: 'sabtain' }),
  ], 'daily', new Date(2026, 11, 12), new Date(2026, 11, 12));
  assert.equal(result.buckets.length, 24);
  assert.equal(result.buckets[10].revenue, 1500);
  assert.equal(result.buckets[10].transactions, 2);
  assert.equal(result.buckets[10].distinctCustomers, 1);
  assert.equal(result.buckets[11].revenue, 800);
  assert.equal(result.buckets[11].returns, -200);
  assert.equal(result.totals.revenue, 2300);
  assert.equal(result.totals.cash, 1500);
  assert.equal(result.totals.online, 300);
  assert.equal(result.totals.credit, 700);
  assert.equal(result.totals.transactions, 4);
  assert.equal(result.totals.distinctCustomers, 2);
  assert.equal(result.excludedLegacy, 1);
});

test('weekly and monthly trends are per day', () => {
  const sales = [
    sale('2026-12-07T05:00:00Z', 100),
    sale('2026-12-08T05:00:00Z', 200, 'online'),
    sale('2026-12-12T05:00:00Z', 300, 'credit', { customerId: 'x' }),
  ];
  const weekly = buildDashboardTrend(sales, 'weekly', new Date(2026, 11, 7), new Date(2026, 11, 12));
  assert.equal(weekly.buckets.length, 6);
  assert.deepEqual(weekly.buckets.map(b => b.revenue), [100, 200, 0, 0, 0, 300]);
  const monthly = buildDashboardTrend(sales, 'monthly', new Date(2026, 11, 1), new Date(2026, 11, 12));
  assert.equal(monthly.buckets.length, 12);
  assert.equal(monthly.totals.revenue, 600);
  assert.equal(monthly.totals.distinctCustomers, 1);
});

import { computeDashboardPeriodMetrics } from '../dashboardTotals';

test('period metrics reconcile sale COGS gross percent expense and returns', () => {
  const metrics = computeDashboardPeriodMetrics({
    sales: [
      sale('2026-12-12T05:00:00Z', 1000, 'cash', { totalCOGS: 600 }),
      sale('2026-12-12T06:00:00Z', 500, 'split', { totalCOGS: 300, splitAmounts: { cash: 200, online: 200, credit: 100 } }),
      sale('2026-12-12T07:00:00Z', -200, 'return', { totalCOGS: 120 }),
      sale('2026-12-12T08:00:00Z', 1, 'credit', { totalCOGS: 50 }),
    ],
    expenses: [
      { id: 'e1', amount: 100, category: 'Rent' },
      { id: 'inv', amount: 999, category: 'Purchase' },
    ],
    bills: [
      { kind: 'expense', status: 'unpaid', amount: 50, billDate: '2026-12-12' },
      { kind: 'inventory', status: 'unpaid', amount: 777, billDate: '2026-12-12' },
      { kind: 'expense', status: 'void', amount: 888, billDate: '2026-12-12' },
    ],
    inventoryExpenseIds: new Set(['inv']),
    products: [],
    startDate: new Date(2026, 11, 12),
    endDate: new Date(2026, 11, 12),
  });
  assert.equal(metrics.grossSale, 1500);
  assert.equal(metrics.returns, -200);
  assert.equal(metrics.totalSale, 1300);
  assert.equal(metrics.cogs, 780);
  assert.equal(metrics.grossProfit, 520);
  assert.equal(metrics.grossProfitPercent, 40);
  assert.equal(metrics.totalExpense, 150);
  assert.equal(metrics.netProfit, 370);
  assert.equal(metrics.cashSale, 1200);
  assert.equal(metrics.onlineSale, 200);
  assert.equal(metrics.creditSale, 100);
  assert.equal(metrics.excludedLegacy, 1);
});

test('gross profit percent handles zero sale', () => {
  const metrics = computeDashboardPeriodMetrics({
    sales: [], expenses: [], bills: [], products: [],
    startDate: new Date(2026, 11, 12), endDate: new Date(2026, 11, 12),
  });
  assert.equal(metrics.grossProfitPercent, 0);
});
