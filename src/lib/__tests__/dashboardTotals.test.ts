import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardTrend, buildDashboardSaleDetails, computeDashboardFinanceTotals } from '../dashboardTotals';

test('finance totals are own shop only, shared owned here once, other shop excluded', () => {
  const accounts = [
    { id: 'c1', ownerShopId: 'own', type: 'shopCash', accountClass: 'cash', balance: 100 },
    { id: 'o1', ownerShopId: 'own', type: 'primaryOnline', accountClass: 'online', balance: 50 },
    { id: 'askari', ownerShopId: 'own', type: 'secondaryBank', name: 'Askari Bank Barakahu', accountClass: 'online', accessScope: 'adminOnly', balance: 200 },
    { id: 'shared-own', ownerShopId: 'own', type: 'secondaryBank', accountClass: 'online', shareScope: 'sharedLinked', balance: 300 },
    { id: 'r1', ownerShopId: 'own', type: 'secondaryBank', accountClass: 'otherCurrentAsset', balance: 121600 },
    { id: 'p1', ownerShopId: 'own', type: 'secondaryBank', accountClass: 'currentLiability', balance: -5000 },
    { id: 'shared-other', ownerShopId: 'other', type: 'secondaryBank', accountClass: 'online', shareScope: 'sharedLinked', balance: 4150 },
    { id: 'other-cash', ownerShopId: 'other', type: 'shopCash', accountClass: 'cash', balance: 9999 },
  ];
  const summaries = [{ shopId: 'other', accounts: [
    { id: 'c2', type: 'shopCash', accountClass: 'cash', balance: 200 },
    { id: 'p2', type: 'secondaryBank', accountClass: 'currentLiability', balance: -121600 },
  ]}];
  const totals = computeDashboardFinanceTotals(accounts, summaries, 'own', true);
  assert.equal(totals.cash, 100);
  assert.equal(totals.online, 550);
  assert.equal(totals.cashOnline, 650);
  assert.equal(totals.receivableAccounts, 121600);
  assert.equal(totals.payableAccounts, 5000);
  const cashier = computeDashboardFinanceTotals(accounts, summaries, 'own', false);
  assert.deepEqual([cashier.cash, cashier.online, cashier.receivableAccounts, cashier.payableAccounts], [100, 0, 0, 0]);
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


test('sale details group receipts/items behind trend buckets and reconcile', () => {
  const sales = [
    sale('2026-12-12T05:15:00Z', 1500, 'split', {
      id: 'abc123456', customerName: 'Ali', totalCOGS: 900,
      splitAmounts: { cash: 1000, online: 500, credit: 0 },
      items: [
        { productId: 'p1', productName: 'Tokyo Mango', saleType: 'refill', quantity: 1, refillAmount: 5, unitPrice: 100, totalPrice: 500 },
        { productId: 'p2', productName: 'Caliburn G3 Coil', saleType: 'regular', quantity: 2, unitPrice: 500, totalPrice: 1000 },
      ],
    }),
    sale('2026-12-12T05:45:00Z', -200, 'return', {
      id: 'ret999', totalCOGS: 120,
      items: [{ productName: 'Tokyo Mango', saleType: 'refill', quantity: 1, refillAmount: 2, unitPrice: 100, totalPrice: 200 }],
    }),
    sale('2026-12-12T06:05:00Z', 700, 'credit', { id: 'cred777', customerName: 'Sara', items: [] }),
  ];
  const trend = buildDashboardTrend(sales, 'daily', new Date(2026, 11, 12), new Date(2026, 11, 12));
  const details = buildDashboardSaleDetails(sales, 'daily', []);
  const bucket = trend.buckets[10];
  const rows = details.get(bucket.key) || [];
  assert.equal(rows.length, 2);
  assert.equal(rows.reduce((a, r) => a + r.total, 0), bucket.revenue);
  assert.equal(rows[1].receipt, '#123456');
  assert.equal(rows[1].items[0].qtyLabel, '5ml refill');
  assert.equal(rows[1].items[1].qtyLabel, '2 pc');
  assert.equal(rows[1].items.reduce((a, i) => a + i.cogs, 0), 900);
  assert.equal(rows[1].profit, 600);
  assert.equal(rows[0].isReturn, true);
  assert.equal(rows[0].total, -200);
  assert.equal(details.get('h11')?.[0].isCredit, true);
});


test('bank-group host dashboard online uses own share only, combined separate; non-host and cashier do not', () => {
  const hostAccounts = [
    { id: 'hc-cash', ownerShopId: 'hostelcity', type: 'shopCash', accountClass: 'cash', balance: 27660 },
    { id: 'hc-online', ownerShopId: 'hostelcity', type: 'primaryOnline', accountClass: 'online', balance: 2750 },
    { id: 'hc-askari', ownerShopId: 'hostelcity', type: 'secondaryBank', name: 'Askari Bank Hostelcity', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 4150 },
  ];
  const summaries = [{ shopId: 'barakahu', shopName: 'Moon Vapes Barakahu', accounts: [
    { id: 'bk-cash', type: 'shopCash', accountClass: 'cash', balance: 25450 },
    { id: 'bk-askari', type: 'secondaryBank', accountClass: 'online', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 200 },
  ]}];
  const host = computeDashboardFinanceTotals(hostAccounts, summaries, 'hostelcity', true);
  assert.equal(host.cash, 27660);
  assert.equal(host.online, 2750 + 4150); // own share only, not combined 4350
  assert.equal(host.cashOnline, 34560);
  assert.deepEqual(host.bankGroup, {
    groupKey: 'askari', ownShare: 4150, otherShare: 200, total: 4350,
    otherShopName: 'Moon Vapes Barakahu', isTotalHost: true,
  });

  const barakahuAccounts = [
    { id: 'bk-cash', ownerShopId: 'barakahu', type: 'shopCash', accountClass: 'cash', balance: 25450 },
    { id: 'bk-online', ownerShopId: 'barakahu', type: 'primaryOnline', accountClass: 'online', balance: 100 },
    { id: 'bk-askari', ownerShopId: 'barakahu', type: 'secondaryBank', name: 'Askari Bank Barakahu', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 200 },
    // Stale host-share row left in cache must never count in Barakahu.
    { id: 'hc-askari', ownerShopId: 'hostelcity', type: 'secondaryBank', name: 'Askari Bank Hostelcity', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 4150 },
  ];
  const staleSummary = [{ shopId: 'hostelcity', shopName: 'Moon Vapes Hostel City', accounts: [
    { id: 'hc-askari', type: 'secondaryBank', accountClass: 'online', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 4150 },
  ]}];
  const nonHost = computeDashboardFinanceTotals(barakahuAccounts, staleSummary, 'barakahu', true);
  assert.equal(nonHost.online, 300);
  assert.equal(nonHost.cashOnline, 25750);
  assert.equal(nonHost.bankGroup, null);

  const cashier = computeDashboardFinanceTotals(hostAccounts, summaries, 'hostelcity', false);
  assert.deepEqual([cashier.cash, cashier.online, cashier.cashOnline, cashier.bankGroup], [27660, 0, 27660, null]);
});
