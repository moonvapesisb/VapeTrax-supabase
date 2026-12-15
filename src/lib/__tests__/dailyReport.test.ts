import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCashPosition, buildElectricity, buildEmployeeAllowance,
  buildUpcomingRecurring, buildStockAlerts, filterReportExpenses,
} from '../../../api/daily-report';

test('Hostelcity Askari combined separate, own total not double-counted', () => {
  const accounts = [
    { id: 'cash', name: 'Shop Cash', type: 'shopCash', accountClass: 'cash', balance: 10000 },
    { id: 'online', name: 'Shop Online', type: 'primaryOnline', accountClass: 'online', balance: 2000 },
    { id: 'ask', name: 'Askari Bank Hostelcity', type: 'bank', accountClass: 'online', balance: 3000, bankGroupKey: 'askari' },
    { id: 'recv', name: 'Barakahu Receivable', accountClass: 'otherCurrentAsset', balance: 99999 },
  ];
  const r = buildCashPosition(accounts,
    { ownId: 'ask', ownShare: 3000, otherShare: 7000, otherShopName: 'Moon Vapes Barakahu' },
    'hostelcity');
  assert.equal(r.cashInHand, 10000);
  assert.equal(r.onlineExcludingAskari, 2000);
  assert.equal(r.askariOwnShare, 3000);
  assert.equal(r.askariCombinedTotal, 10000);
  assert.equal(r.ownTotal, 15000);
  const b = buildCashPosition(accounts, null, 'barakahu');
  assert.equal(b.askariCombinedTotal, null);
  assert.equal(b.ownTotal, 15000);
});

test('electricity cycle day/total/average/max with amount; missing setup explicit', () => {
  const meter = { id: 'm1', utilityType: 'electricity', isActive: true, name: 'Main',
    billingCycleStartDate: '2026-12-01', lastBilledReading: 1000,
    nextBillDate: '2027-01-01', tariffMode: 'effective', effectiveRate: 50, minimumBill: 0 };
  const readings = [
    { meterId: 'm1', readingDate: '2026-12-02', readingValue: 1020 },
    { meterId: 'm1', readingDate: '2026-12-03', readingValue: 1055 },
    { meterId: 'm1', readingDate: '2026-12-04', readingValue: 1080 },
  ];
  const r = buildElectricity([meter], readings, [], '2026-12-04');
  assert.equal(r.dayUnits, 25);
  assert.equal(r.dayAmountEstimated, 1250);
  assert.equal(r.totalUnitsTillDate, 80);
  assert.equal(r.totalAmountEstimated, 4000);
  assert.equal(r.averageUnitsPerDay, 26.67);
  assert.deepEqual(r.maximumDay, { date: '2026-12-03', units: 35, usageCost: 1750, amountEstimated: 1750 });
  assert.deepEqual(r.minimumDay, { date: '2026-12-02', units: 20, usageCost: 1000, amountEstimated: 1000 });
  assert.deepEqual(r.dailySeries.map((d: any) => [d.date, d.units]),
    [['2026-12-02', 20], ['2026-12-03', 35], ['2026-12-04', 25]]);
  const missing = buildElectricity([], [], [], '2026-12-04');
  assert.equal(missing.status, 'setup_missing');
  assert.equal(missing.totalAmountEstimated, null);
  const gap = buildElectricity([meter],
    [{ meterId: 'm1', readingDate: '2026-12-04', readingValue: 1080 }], [], '2026-12-04');
  assert.equal(gap.dayUnits, null); // multi-day interval never split
  assert.equal(gap.totalUnitsTillDate, 80);
  assert.equal(gap.maximumDay, null); assert.equal(gap.minimumDay, null);
  assert.equal(gap.dailySeries.length, 0);
  assert.match(gap.basisNote, /never split/);
  const one = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 1076.8 },
    { meterId: 'm1', readingDate: '2026-12-14', readingValue: 1080 }], [], '2026-12-14');
  assert.equal(one.maximumDay.units, 3.2); assert.equal(one.minimumDay.units, 3.2);
  assert.match(one.basisNote, /same day/);
});

test('allowance combined over-usage, day this-shop, no codes', () => {
  const profile = { id: 'a1', shopId: 'shop1', customerId: 'c1', employeeName: 'Sabtain',
    employeeKey: 'sabtain', monthlyMlAllowance: 20, coilBenefitType: 'free',
    coilMonthlyLimit: 1, coilPrice: 0, isActive: true,
    overuseChargeMode: 'custom', customOverMlRate: 90, customOverCoilAmount: null };
  const linked = [profile, { ...profile, id: 'a2', shopId: 'shop2', customerId: 'c2' }];
  const usage = [
    { id: 'u1', shopId: 'shop1', allowanceId: 'a1', usageDate: '2026-12-10', kind: 'ml', quantity: 27, amountPayable: 630 },
    { id: 'u2', shopId: 'shop2', allowanceId: 'a2', usageDate: '2026-12-12', kind: 'ml', quantity: 3, amountPayable: 270 },
    { id: 'u3', shopId: 'shop1', allowanceId: 'a1', usageDate: '2026-12-14', kind: 'coil', quantity: 2, amountPayable: 600 },
  ];
  const r = buildEmployeeAllowance({ profiles: [profile], linkedProfiles: linked,
    usage, sales: [], customers: [{ id: 'c1', creditBalance: 1215 }],
    products: [], dateStr: '2026-12-14', shopId: 'shop1' });
  const e = r.employees[0];
  assert.equal(e.scope, 'combined_shops');
  assert.equal(e.mlUsed, 30); assert.equal(e.mlOver, 10); assert.equal(e.mlRemaining, 0);
  assert.equal(e.coilsOver, 1);
  assert.equal(e.amountPayableMonth, 1500);
  assert.equal(e.dayThisShop.coils, 2);
  assert.equal(e.outstandingCreditThisShop, 1215);
  assert.equal(JSON.stringify(r).includes('code'), false);
});

test('upcoming recurring dedupes generated bill, salary previous period, cumulative shortfall', () => {
  const r = buildUpcomingRecurring({
    dateStr: '2026-12-14', availableCash: 20000,
    vendors: [{ id: 'v1', name: 'Sabtain' }, { id: 'v2', name: 'Raja Mahran' }],
    bills: [{ id: 'b1', vendorId: 'v1', category: 'Salary', description: 'Sabtain Salary',
      amount: 30000, amountPaid: 5000, dueDate: '2026-12-20', status: 'partly_paid',
      recurringTemplateId: 't1', servicePeriodStart: '2026-11-01',
      servicePeriodEnd: '2026-11-30', expenseDate: '2026-11-30' }],
    templates: [
      { id: 't1', vendorId: 'v1', category: 'Salary', description: 'Sabtain Salary',
        amount: 30000, frequency: 'monthly', dueDay: 20, nextDueDate: '2026-12-20',
        isActive: true, expensePeriodOffset: -1 },
      { id: 't2', vendorId: 'v2', category: 'Rent', description: 'Shop Rent',
        amount: 10000, frequency: 'monthly', dueDay: 21, nextDueDate: '2026-12-21',
        isActive: true, expensePeriodOffset: 0 },
      { id: 't3', vendorId: 'v2', category: 'Internet', description: 'Internet',
        amount: 5000, frequency: 'monthly', dueDay: 25, nextDueDate: '2026-12-25',
        isActive: true, expensePeriodOffset: 0 },
    ],
  });
  assert.equal(r.windowStart, '2026-12-15');
  assert.equal(r.windowEnd, '2026-12-21');
  assert.equal(r.items.length, 2); // t1 deduped, t3 outside window
  assert.equal(r.items[0].amount, 25000);
  assert.equal(r.items[0].expensePeriod, 'Nov 2026');
  assert.equal(r.totalDue, 35000);
  assert.equal(r.cashOverShort, -15000);
  assert.equal(r.shortfall, 15000);
  assert.deepEqual(r.byDueDate.map((d: any) => d.cashAfter), [-5000, -15000]);
});

test('inventory watch countdown, top used, allowance usage included', () => {
  const products = [
    { id: 'p1', name: 'Mint Bubblegum', category: 'e-liquid', stockQuantity: 50, minStockLevel: 60, bottleSize: 30 },
    { id: 'p2', name: 'Slow Device', category: 'device', stockQuantity: 100, minStockLevel: 2 },
  ];
  const sales = Array.from({ length: 28 }, (_, i) => ({
    paymentMethod: 'cash',
    saleDate: new Date(Date.parse('2026-12-14T12:00:00+05:00') - i * 86400000).toISOString(),
    items: [{ productId: 'p1', category: 'e-liquid', saleType: 'refill', quantity: 1, refillAmount: 10 }],
  }));
  const now = Date.parse('2026-12-14T23:59:59+05:00');
  const r = buildStockAlerts(products, sales, now, [], '2026-12-14');
  const mint = r.inventoryWatch.urgent.find((x: any) => x.product === 'Mint Bubblegum');
  assert.ok(mint);
  assert.equal(mint.avgDailyUse, 10);
  assert.equal(mint.daysLeft, 5);
  assert.equal(mint.daysLeftApprox, 5);
  assert.equal(mint.projectedStockoutDate, '2026-12-19');
  assert.match(mint.countdown, /5 days left/);
  assert.equal(r.inventoryWatch.topUsed[0].product, 'Mint Bubblegum');
  assert.equal(r.stockAlerts[0].product, 'Mint Bubblegum');
});

import { buildCashReconciliationStatus } from '../../../api/daily-report';
test('cash reconciliation + meter reading status both states', () => {
  const missing = buildCashReconciliationStatus(null, '2026-12-14');
  assert.equal(missing.entered, false);
  assert.equal(missing.label, 'CASH NOT RECONCILED');
  const draft = buildCashReconciliationStatus(
    { status: 'draft', countedClosing: 100, expectedClosing: 100, difference: 0 }, '2026-12-14');
  assert.equal(draft.entered, false);
  const done = buildCashReconciliationStatus(
    { status: 'approved', countedClosing: 4900, expectedClosing: 4950, difference: -50,
      submittedByName: 'Sabtain', submittedAt: '2026-12-14T23:40:00+05:00' }, '2026-12-14');
  assert.equal(done.label, 'Cash Reconciled');
  assert.equal(done.differenceLabel, 'short');
  assert.equal(done.reconciledBy, 'Sabtain');
  const meter = { id: 'm1', utilityType: 'electricity', isActive: true, name: 'Main',
    billingCycleStartDate: '2026-12-01', lastBilledReading: 1000,
    tariffMode: 'effective', effectiveRate: 50 };
  const entered = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 1295 },
    { meterId: 'm1', readingDate: '2026-12-14', readingValue: 1320,
      createdAt: '2026-12-14T23:35:00+05:00' }], [], '2026-12-14');
  assert.equal(entered.readingEntered, true);
  assert.equal(entered.readingLabel, 'Electricity Units Added');
  assert.equal(entered.readings[0].unitsThatDay, 25);
  const notEntered = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 1295 }], [], '2026-12-14');
  assert.equal(notEntered.readingEntered, false);
  assert.equal(notEntered.readingLabel, 'ELECTRICITY UNITS NOT ADDED');
});

test('credit waiver excluded from shareholder report expenses/total only', () => {
  const items = filterReportExpenses([
    { category: 'Miscellaneous', amount: 50 },
    { category: 'Credit Waiver', amount: 36 },
    { category: 'Employee Allowance', amount: 130 }]);
  assert.deepEqual(items.map((i: any) => i.amount), [50, 130]);
  assert.equal(items.reduce((s: number, i: any) => s + i.amount, 0), 180);
});

test('electricity usage cost nonzero under minimum bill; fixed/minimum separate', () => {
  const meter = { id: 'm1', utilityType: 'electricity', isActive: true, name: 'Barakahu Shop',
    billingCycleStartDate: '2026-12-04', lastBilledReading: 426.5,
    tariffMode: 'effective', effectiveRate: 60, minimumBill: 5000 };
  const r = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 458.2 },
    { meterId: 'm1', readingDate: '2026-12-14', readingValue: 461.4 }],
    [{ meterId: 'm1', periodStart: '2026-11-04', periodEnd: '2026-12-03',
       unitsBilled: 210, amount: 12600, dueDate: '2026-12-20' }], '2026-12-14');
  assert.equal(r.dayUnits, 3.2);
  assert.equal(r.todayUsageCost, 192);          // not Rs 0 under minimum
  assert.equal(r.dayAmountEstimated, 192);
  assert.equal(r.totalUnitsTillDate, 34.9);
  assert.equal(r.totalUsageCostTillDate, 2094);
  assert.equal(r.averageUsageCostPerDay, 209.4);
  assert.equal(r.costPerUnit, 60);
  assert.equal(r.marginalCostPerUnit, 60);
  assert.equal(r.fixedChargesInclTax, 0);
  assert.equal(r.minimumAdjustment, 2906);
  assert.equal(r.totalEstimatedBill, 5000);
  assert.equal(r.totalAmountEstimated, 5000);
  assert.equal(r.totalUsageCostTillDate + r.fixedChargesInclTax + r.minimumAdjustment,
    r.totalEstimatedBill);
  assert.equal(r.maximumDay.usageCost, 192);
  assert.equal(r.minimumDay.usageCost, 192);
  assert.equal(r.dailySeries[0].usageCost, 192);
  assert.match(r.tariffBasis, /effective rate Rs 60/);
  assert.equal(r.actualBill.amount, 12600);
});

test('electricity slab usage cost at cumulative slab position + fuel/tax/fixed', () => {
  const meter = { id: 'm1', utilityType: 'electricity', isActive: true, name: 'Main',
    billingCycleStartDate: '2026-12-01', lastBilledReading: 0,
    tariffMode: 'slab', slabs: [{ upTo: 100, rate: 10 }, { upTo: null, rate: 20 }],
    fuelAdjustmentPerUnit: 2, taxPercent: 10, fixedCharges: 500,
    otherCharges: 100, minimumBill: 0 };
  const r = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 90 },
    { meterId: 'm1', readingDate: '2026-12-14', readingValue: 120 }], [], '2026-12-14');
  // total 120: energy 1400 + fuel 240 + tax-on-variable 164 = 1804
  assert.equal(r.energyCost, 1400); assert.equal(r.fuelCost, 240);
  assert.equal(r.taxOnVariable, 164); assert.equal(r.totalUsageCostTillDate, 1804);
  // today 90->120 crosses slab: var(120)-var(90) = 1804-1188 = 616
  assert.equal(r.todayUsageCost, 616);
  assert.equal(r.fixedCharges, 500); assert.equal(r.otherCharges, 100);
  assert.equal(r.taxOnFixedCharges, 60); assert.equal(r.fixedChargesInclTax, 660);
  assert.equal(r.minimumAdjustment, 0);
  assert.equal(r.totalEstimatedBill, 2464);
  assert.equal(r.costPerUnit, 15.03);
  assert.equal(r.marginalCostPerUnit, 24.2); // (20+2)*1.10
});

test('electricity tariff rate missing/zero explicit, usage cost null', () => {
  const meter = { id: 'm1', utilityType: 'electricity', isActive: true, name: 'Main',
    billingCycleStartDate: '2026-12-01', lastBilledReading: 100,
    tariffMode: 'effective', effectiveRate: 0, minimumBill: 5000 };
  const r = buildElectricity([meter], [
    { meterId: 'm1', readingDate: '2026-12-13', readingValue: 130 },
    { meterId: 'm1', readingDate: '2026-12-14', readingValue: 133.2 }], [], '2026-12-14');
  assert.equal(r.todayUsageCost, null);
  assert.equal(r.totalUsageCostTillDate, null);
  assert.equal(r.totalEstimatedBill, null);
  assert.equal(r.tariff.configured, false);
  assert.match(r.message, /Tariff rate missing or zero/);
  assert.match(r.amountNote, /cannot be calculated/);
});
