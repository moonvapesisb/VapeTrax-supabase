import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeProfitLoss, pakistanMonthRange, profitLossLedgerExportLines,
  profitLossStatementLines, PROFIT_LOSS_LEDGER_KEYS,
} from '../profitLoss';

test('accrual revenue includes credit, returns reduce revenue and COGS', () => {
  const r = computeProfitLoss([
    { paymentMethod: 'cash', totalAmount: 10000, totalCOGS: 6000 },
    { paymentMethod: 'credit', totalAmount: 3000, totalCOGS: 1800 },
    { paymentMethod: 'split', totalAmount: 2000, totalCOGS: 1200 },
    { paymentMethod: 'return', totalAmount: -1000, totalCOGS: -600 },
  ], [], [], new Set(), []);
  assert.equal(r.grossSales, 15000);
  assert.equal(r.returns, 1000);
  assert.equal(r.netRevenue, 14000);
  assert.equal(r.cogs, 8400);
  assert.equal(r.grossProfit, 5600);
  assert.equal(r.counts.sales, 3);
  assert.equal(r.counts.returns, 1);
});

test('legacy Rs1 employee credit sale excluded, normal credit kept', () => {
  const r = computeProfitLoss([
    { paymentMethod: 'credit', totalAmount: 1, totalCOGS: 100 },
    { paymentMethod: 'credit', totalAmount: 250, totalCOGS: 150 },
  ], [{ category: 'Employee Allowance', amount: 100 }], [], new Set(), []);
  assert.equal(r.netRevenue, 250);
  assert.equal(r.cogs, 150);
  assert.equal(r.employeeAllowance, 100);
  assert.equal(r.netProfit, 0);
  assert.equal(r.counts.legacyAllowanceSalesExcluded, 1);
  assert.equal(r.excluded.legacyAllowanceAmount, 1);
});

test('inventory expenses and inventory bills excluded from operating expenses', () => {
  const r = computeProfitLoss([], [
    { id: 'inv-1', category: 'Miscellaneous', amount: 50000 },
    { id: 'legacy', category: 'Purchase', amount: 20000 },
    { id: 'rent', category: 'Rent', amount: 30000 },
  ], [
    { kind: 'inventory', status: 'unpaid', category: 'Purchase', amount: 40000, billDate: '2026-12-05' },
  ], new Set(['inv-1']), [], { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(r.operatingExpenses, 30000);
  assert.equal(r.counts.inventoryExpensesExcluded, 2);
  assert.equal(r.excluded.inventoryExpenseAmount, 70000);
  assert.equal(r.counts.inventoryBillsExcluded, 1);
  assert.equal(r.excluded.inventoryBillAmount, 40000);
});

test('unpaid and paid expense bills incurred once in billDate period', () => {
  const r = computeProfitLoss([], [
    { id: 'tea', category: 'Utilities', amount: 500 },
  ], [
    { kind: 'expense', status: 'unpaid', category: 'Utilities', amount: 13000, billDate: '2026-12-04' },
    { kind: 'expense', status: 'paid', category: 'Rent', amount: 30000, billDate: '2026-12-01' },
    { kind: 'expense', status: 'void', category: 'Rent', amount: 99999, billDate: '2026-12-02' },
    { kind: 'expense', status: 'unpaid', category: 'Rent', amount: 88888, billDate: '2027-01-01' },
  ], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(r.paidOperatingExpenses, 500);
  assert.equal(r.billsIncurred, 43000);
  assert.equal(r.operatingExpenses, 43500);
  assert.equal(r.counts.bills, 2);
  assert.equal(r.counts.voidBillsExcluded, 1);
  assert.deepEqual(
    r.categories.map(c => [c.category, c.paidExpenses, c.billsIncurred, c.total]),
    [['Rent', 0, 30000, 30000], ['Utilities', 500, 13000, 13500]],
  );
});

test('category grouping, blank category, employee allowance and net', () => {
  const r = computeProfitLoss([
    { paymentMethod: 'online', totalAmount: 20000, totalCOGS: 12000 },
  ], [
    { category: '', amount: 1000 },
    { category: 'Employee Allowance', amount: 650 },
    { category: 'employee allowance', amount: 150 },
  ], [
    { kind: 'expense', status: 'partly_paid', category: 'Salary', amount: 5000, billDate: '2026-12-03' },
  ], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(r.grossProfit, 8000);
  assert.equal(r.employeeAllowance, 800);
  assert.equal(r.operatingExpenses, 6800);
  assert.equal(r.netProfit, 1200);
  assert.equal(r.categories.find(c => c.category === 'Miscellaneous')?.total, 1000);
});

test('COGS fallback from products and zero-COGS note count', () => {
  const r = computeProfitLoss([
    { paymentMethod: 'cash', totalAmount: 3000, items: [{ productId: 'p1', quantity: 1 }] },
    { paymentMethod: 'cash', totalAmount: 1000, totalCOGS: 0, items: [] },
  ], [], [], new Set(), [{ id: 'p1', costPrice: 1600 }]);
  assert.equal(r.cogs, 1600);
  assert.equal(r.counts.zeroCogsSales, 1);
});

test('Pakistan month presets use Karachi calendar month', () => {
  // 31 Dec 20:00 UTC is already 1 Jan in Karachi.
  const now = new Date('2026-12-31T20:00:00Z');
  assert.deepEqual(pakistanMonthRange(0, now), {
    startDate: '2027-01-01', endDate: '2027-01-31',
  });
  assert.deepEqual(pakistanMonthRange(-1, now), {
    startDate: '2026-12-01', endDate: '2026-12-31',
  });
});

test('statement lines carry P&L totals for Excel export', () => {
  const r = computeProfitLoss([
    { paymentMethod: 'cash', totalAmount: 1000, totalCOGS: 600 },
  ], [{ category: 'Rent', amount: 100 }], [], new Set(), []);
  const lines = profitLossStatementLines(r, '2026-12-01 to 2026-12-31');
  assert.equal(lines.find(l => l.Line === 'Net revenue')?.Amount, 1000);
  assert.equal(lines.find(l => l.Line === 'Rent')?.Amount, -100);
  assert.equal(lines.find(l => l.Line === 'Net profit')?.Amount, 300);
});

test('ledgers reconcile revenue, returns, COGS and derived lines', () => {
  const r = computeProfitLoss([
    {
      id: 'sale-000001', paymentMethod: 'credit', totalAmount: 3000, totalCOGS: 1800,
      saleDate: '2026-12-02T10:00:00+05:00', customerId: 'cust-1',
      items: [{ productName: 'Tokyo Mango', quantity: 1, unitPrice: 3000, totalPrice: 3000 }],
    },
    {
      id: 'sale-000002', paymentMethod: 'cash', totalAmount: 10000, totalCOGS: 6000,
      saleDate: '2026-12-01T09:00:00+05:00', items: [],
    },
    {
      id: 'return-0003', paymentMethod: 'return', totalAmount: -1000, totalCOGS: -600,
      saleDate: '2026-12-03T11:00:00+05:00', items: [],
    },
  ], [], [], new Set(), [], undefined, {
    customerNames: new Map([['cust-1', 'Abdullah']]),
  });

  const revenue = r.ledgers[PROFIT_LOSS_LEDGER_KEYS.grossSales];
  const returns = r.ledgers[PROFIT_LOSS_LEDGER_KEYS.returns];
  const cogs = r.ledgers[PROFIT_LOSS_LEDGER_KEYS.cogs];
  assert.equal(revenue.total, r.grossSales);
  assert.equal(returns.total, -r.returns);
  assert.equal(cogs.total, -r.cogs);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.netRevenue].total, r.netRevenue);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.grossProfit].total, r.grossProfit);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.netProfit].total, r.netProfit);
  // Chronological even though input was not, with exact running total.
  assert.deepEqual(revenue.entries.map(e => e.reference), ['#000002', '#000001']);
  assert.deepEqual(revenue.entries.map(e => e.runningTotal), [10000, 13000]);
  assert.match(revenue.entries[1].detail, /Abdullah/);
  assert.match(revenue.entries[1].detail, /Tokyo Mango/);
  assert.equal(returns.entries[0].amount, -1000);
  assert.equal(returns.entries[0].debit, 1000);
  assert.equal(cogs.entries.at(-1)?.amount, 600);
  assert.equal(cogs.entries.at(-1)?.credit, 600);
});

test('category ledger distinguishes paid expense, bill incurred and allowance', () => {
  const r = computeProfitLoss([], [
    {
      id: 'exp-tea', category: 'Utilities', description: 'Tea', amount: 500,
      expenseDate: '2026-12-02T12:00:00+05:00', paidFromAccountId: 'cash-1',
    },
    {
      id: 'exp-allowance', category: 'Employee Allowance', description: 'Sabtain coil',
      amount: 650, expenseDate: '2026-12-03T12:00:00+05:00', allowanceUsageId: 'usage-1',
    },
  ], [
    {
      id: 'bill-electric', kind: 'expense', status: 'partly_paid', category: 'Utilities',
      description: 'Electricity bill', amount: 13000, amountPaid: 3000,
      billDate: '2026-12-04', dueDate: '2026-12-20', vendorId: 'vendor-1',
    },
  ], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' }, {
    vendorNames: { 'vendor-1': 'IESCO' },
    accountNames: { 'cash-1': 'Shop Cash' },
  });

  const utilities = r.ledgers['expense:utilities'];
  const allowance = r.ledgers['expense:employee allowance'];
  assert.equal(utilities.total, -13500);
  assert.deepEqual(utilities.entries.map(e => e.source), ['Paid Expense', 'Bill Incurred']);
  assert.equal(utilities.entries[0].paymentOrStatus, 'Shop Cash');
  assert.match(utilities.entries[1].detail, /IESCO/);
  assert.match(utilities.entries[1].paymentOrStatus, /Partly Paid/);
  assert.equal(utilities.entries[1].amountPaid, 3000);
  assert.equal(utilities.entries[1].balance, 10000);
  assert.equal(utilities.entries[1].dueDate, '2026-12-20');
  assert.equal(allowance.total, -r.employeeAllowance);
  assert.equal(allowance.entries[0].source, 'Employee Allowance');
  assert.equal(
    r.ledgers[PROFIT_LOSS_LEDGER_KEYS.operatingExpenses].total,
    -r.operatingExpenses,
  );
});

test('excluded inventory and legacy ledgers verify but do not enter net', () => {
  const r = computeProfitLoss([
    { id: 'legacy-1', paymentMethod: 'credit', totalAmount: 1, totalCOGS: 100, items: [] },
    { id: 'sale-1', paymentMethod: 'cash', totalAmount: 1000, totalCOGS: 600, items: [] },
  ], [
    { id: 'inv-exp', category: 'Miscellaneous', description: 'Stock paid', amount: 50000 },
    { id: 'rent', category: 'Rent', description: 'Rent', amount: 100 },
  ], [
    {
      id: 'inv-bill', kind: 'inventory', status: 'unpaid', category: 'Purchase',
      description: 'Stock bill', amount: 40000, amountPaid: 0, billDate: '2026-12-05',
    },
  ], new Set(['inv-exp']), [], { startDate: '2026-12-01', endDate: '2026-12-31' });

  const inventory = r.ledgers[PROFIT_LOSS_LEDGER_KEYS.excludedInventory];
  const legacy = r.ledgers[PROFIT_LOSS_LEDGER_KEYS.excludedLegacy];
  assert.equal(inventory.total, 90000);
  assert.equal(inventory.total, r.excluded.inventoryPurchaseAmount);
  assert.equal(inventory.excluded, true);
  assert.deepEqual(inventory.entries.map(e => e.source), ['Excluded', 'Excluded']);
  assert.equal(legacy.total, 1);
  assert.equal(legacy.excluded, true);
  assert.equal(r.netProfit, 300);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.netProfit].total, 300);
  assert.ok(!r.ledgers[PROFIT_LOSS_LEDGER_KEYS.netProfit].entries
    .some(e => e.referenceId === 'inv-exp' || e.referenceId === 'inv-bill' || e.referenceId === 'legacy-1'));
});

test('ledger export lines carry debit, credit, running and bill fields', () => {
  const r = computeProfitLoss([], [], [
    {
      id: 'bill-rent', kind: 'expense', status: 'unpaid', category: 'Rent',
      description: 'Shop rent', amount: 30000, amountPaid: 0,
      billDate: '2026-12-01', dueDate: '2026-12-20',
    },
  ], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' });
  const lines = profitLossLedgerExportLines(r.ledgers['expense:rent']);
  assert.equal(lines[0].Account, 'Rent');
  assert.equal(lines[0].Source, 'Bill Incurred');
  assert.equal(lines[0].Debit, 30000);
  assert.equal(lines[0].Credit, 0);
  assert.equal(lines[0].SignedAmount, -30000);
  assert.equal(lines[0].RunningTotal, -30000);
  assert.equal(lines[0].BillStatus, 'unpaid');
  assert.equal(lines[0].Balance, 30000);
  assert.equal(lines[0].DueDate, '2026-12-20');
});

test('cash excess and exchange fee gain are other income; shortage expense not double-counted', () => {
  const r = computeProfitLoss(
    [{ id: 's1', paymentMethod: 'cash', totalAmount: 10000, totalCOGS: 6000, saleDate: '2026-12-12T10:00:00+05:00' }],
    [
      { id: 'short', category: 'Cash Shortage', description: 'Cash Shortage — day-end', amount: 50, expenseDate: '2026-12-12' },
      { id: 'fee-short', category: 'Cash Exchange Fee', description: 'fee shortfall', amount: 20, expenseDate: '2026-12-12' },
    ],
    [], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' },
    {
      otherIncome: [
        { id: 'recon-1', date: '2026-12-11', amount: 80, category: 'Cash Excess', description: 'Cash Excess — day-end reconciliation 2026-12-11' },
        { id: 'ex-1', date: '2026-12-12', amount: 30, category: 'Cash Exchange Fee', description: 'Customer cash exchange fee' },
      ],
    },
  );
  assert.equal(r.otherIncome, 110);
  assert.equal(r.operatingExpenses, 70);
  assert.equal(r.netProfit, 10000 - 6000 - 70 + 110);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.otherIncome].total, 110);
  assert.equal(r.ledgers[PROFIT_LOSS_LEDGER_KEYS.netProfit].total, r.netProfit);
  const lines = profitLossStatementLines(r, 'Dec 2026');
  assert.ok(lines.some(l => l.Section === 'Other income' && l.Amount === 110));
});
