import assert from 'node:assert/strict';
import test from 'node:test';
import {
  recognitionForExpenseMonth, recurringPreview, recurringServicePeriod,
} from '../expensePeriod';
import { duePeriods } from '../recurringSchedule';
import { computeProfitLoss } from '../profitLoss';
import { computeDashboardPeriodMetrics } from '../dashboardTotals';
import { computeBalanceSheet } from '../balanceSheetCalc';
import { recurringOccurrences } from '../forecasting';

const SALARY = 30000;
const novSalaryBill = {
  id: 'salary-nov', kind: 'expense', status: 'paid', category: 'Salary',
  description: 'November salary', amount: SALARY, amountPaid: SALARY,
  billDate: '2026-12-10', dueDate: '2026-12-10',
  expenseDate: '2026-11-30',
  servicePeriodStart: '2026-11-01', servicePeriodEnd: '2026-11-30',
};

test('previous-month salary: due 10 Jan accrues 31 Dec, generated 31 Dec', () => {
  assert.deepEqual(recurringServicePeriod('2027-01-10', 'monthly', -1), {
    servicePeriodStart: '2026-12-01', servicePeriodEnd: '2026-12-31',
    expenseDate: '2026-12-31', generationDate: '2026-12-31',
    label: 'Dec 2026',
  });
  assert.match(recurringPreview('2027-01-10', 'monthly', -1),
    /Due 2027-01-10 → expense Dec 2026, accrues 2026-12-31/);
  // Not generated before recognition; generated on 31 Dec unpaid,
  // next due advances to 10 Feb (idempotent period key = due month).
  assert.deepEqual(
    duePeriods('2027-01-10', '2026-12-30', 'monthly', 10, 120, -1).periods, []);
  const generated = duePeriods('2027-01-10', '2026-12-31', 'monthly', 10, 120, -1);
  assert.equal(generated.periods.length, 1);
  assert.equal(generated.periods[0].period, '2027-01');
  assert.equal(generated.periods[0].expenseDate, '2026-12-31');
  assert.equal(generated.newNextDueDate, '2027-02-10');
});

test('same-month existing behaviour unchanged; next month and weekly offsets', () => {
  assert.deepEqual(recurringServicePeriod('2026-12-10', 'monthly', 0), {
    servicePeriodStart: '2026-12-01', servicePeriodEnd: '2026-12-31',
    expenseDate: '2026-12-10', generationDate: '2026-12-10',
    label: 'Dec 2026',
  });
  assert.equal(recurringServicePeriod('2026-12-10', 'monthly', 1).expenseDate,
    '2027-01-01');
  assert.equal(recurringServicePeriod('2026-12-10', 'monthly', 1).generationDate,
    '2026-12-10');
  assert.deepEqual(recurringServicePeriod('2026-12-14', 'weekly', -1), {
    servicePeriodStart: '2026-12-07', servicePeriodEnd: '2026-12-13',
    expenseDate: '2026-12-13', generationDate: '2026-12-13',
    label: '2026-12-07 to 2026-12-13',
  });
});

test('Nov salary due/paid 10 Dec is Nov P&L, no Dec expense', () => {
  const nov = computeProfitLoss([], [], [novSalaryBill], new Set(), [],
    { startDate: '2026-11-01', endDate: '2026-11-30' });
  const dec = computeProfitLoss([], [], [novSalaryBill], new Set(), [],
    { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(nov.operatingExpenses, SALARY);
  assert.ok(dec.operatingExpenses === 0);
  const entry = nov.ledgers['expense:salary'].entries[0];
  assert.equal(entry.date, '2026-11-30');
  assert.match(entry.detail, /Expense period Nov 2026/);
  assert.equal(entry.dueDate, '2026-12-10');

  const dashNov = computeDashboardPeriodMetrics({
    sales: [], expenses: [], bills: [novSalaryBill], products: [],
    startDate: new Date(2026, 10, 1), endDate: new Date(2026, 10, 30),
  });
  const dashDec = computeDashboardPeriodMetrics({
    sales: [], expenses: [], bills: [novSalaryBill], products: [],
    startDate: new Date(2026, 11, 1), endDate: new Date(2026, 11, 31),
  });
  assert.equal(dashNov.totalExpense, SALARY);
  assert.equal(dashDec.totalExpense, 0);
});

test('payable exists 30 Nov–9 Dec and settles on 10 Dec payment', () => {
  const input = (amountPaidAsOf: number) => ({
    shopId: 'shop', shopName: 'Shop', financeAccounts: [],
    bills: [{ ...novSalaryBill, vendorName: 'Staff', amountPaidAsOf }],
    currentYearProfit: 0,
  } as any);
  const vendorPayable = (asOf: string, paidAsOf: number) =>
    computeBalanceSheet(input(paidAsOf), asOf)
      .lines.find(l => l.key === 'vendor-payables')?.amount ?? 0;
  assert.equal(vendorPayable('2026-11-29', 0), 0);
  assert.equal(vendorPayable('2026-11-30', 0), SALARY);
  assert.equal(vendorPayable('2026-12-09', 0), SALARY);
  assert.equal(vendorPayable('2026-12-10', SALARY), 0);
});

test('edit Dec salary to Nov: recognition moves, payment date stays', () => {
  const corrected = recognitionForExpenseMonth('2026-11', '2026-12-10');
  assert.deepEqual(corrected, {
    servicePeriodStart: '2026-11-01', servicePeriodEnd: '2026-11-30',
    expenseDate: '2026-11-30', label: 'Nov 2026',
  });
  // Same-month correction target keeps payment-day recognition.
  assert.equal(recognitionForExpenseMonth('2026-12', '2026-12-10').expenseDate,
    '2026-12-10');
});

test('forecast cash on due date once: template before generation, bill after', () => {
  const template = {
    id: 'salary-template', amount: SALARY, frequency: 'monthly' as const,
    dueDay: 10, nextDueDate: '2027-01-10', isActive: true,
    expensePeriodOffset: -1,
  };
  // 15 Dec forecast: no bill yet, template occurrence 10 Jan.
  assert.deepEqual(
    recurringOccurrences(template, '2026-12-16', '2027-01-31', new Set()),
    [{ date: '2027-01-10', amount: SALARY }]);
  // After 31 Dec generation: bill due 10 Jan is in billsByDate and
  // the template has advanced; generated set also dedupes the due
  // date if nextDueDate has not advanced on a stale read.
  const generated = new Set(['salary-template|2027-01-10']);
  assert.deepEqual(
    recurringOccurrences(template, '2027-01-01', '2027-01-31', generated), []);
  assert.deepEqual(
    recurringOccurrences(
      { ...template, nextDueDate: '2027-02-10' },
      '2027-01-01', '2027-02-28', generated),
    [{ date: '2027-02-10', amount: SALARY }]);
});
