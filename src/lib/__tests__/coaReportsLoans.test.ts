import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCoaRows, coaOpeningAccountType, isLoanPayable, qboAccountType, qboTypeDefaults } from '../coaCalc';
import {
  REPORT_CATALOGUE, groupReports, pushRecent, searchReports,
  toggleFavorite, visibleReports,
} from '../reportsCenter';
import { computePayables } from '../payablesCalc';
import { fundAccountingTreatment, validateFundAddition } from '../fundAdditionsCalc';
import { computeBalanceSheet } from '../balanceSheetCalc';

const coa = (over: any) => ({
  id: over.code, code: over.code, name: over.name, statement: 'balanceSheet',
  section: 'currentAssets', accountClass: 'Bank', normalBalance: 'debit',
  openingBalance: 0, isActive: true, ...over,
});

test('QBO account types derive from stored COA', () => {
  assert.equal(qboAccountType(coa({ code: '1010', name: 'Shop Online' })), 'Bank');
  assert.equal(qboAccountType(coa({ code: '1200', name: 'Customer Receivables', accountClass: 'Accounts Receivable' })), 'Accounts Receivable (A/R)');
  assert.equal(qboAccountType(coa({ code: '2000', name: 'Vendor Payables', section: 'currentLiabilities', accountClass: 'Accounts Payable' })), 'Accounts Payable (A/P)');
  assert.equal(qboAccountType(coa({ code: '2110', name: 'Term Loan — Basit', section: 'nonCurrentLiabilities', accountClass: 'Term Loans' })), 'Long-term Liabilities');
  assert.equal(qboAccountType(coa({ code: '6100', name: 'Shop Rent', statement: 'profitLoss', section: 'operatingExpenses', accountClass: 'Rent' })), 'Expenses');
  assert.equal(qboTypeDefaults('Long-term Liabilities').section, 'nonCurrentLiabilities');
});

test('COA rows: hierarchy, parent rollup, search/type/status filters', () => {
  const accounts = [
    coa({ code: '2100', name: 'Loans', section: 'nonCurrentLiabilities', accountClass: 'Term Loans' }),
    coa({ code: '2110', name: 'Term Loan — Basit', section: 'nonCurrentLiabilities', accountClass: 'Term Loans', parentId: '2100' }),
    coa({ code: '2120', name: 'Term Loan — Ahmer', section: 'nonCurrentLiabilities', accountClass: 'Term Loans', parentId: '2100' }),
    coa({ code: '1010', name: 'Shop Online' }),
    coa({ code: '9990', name: 'Old Account', isActive: false }),
  ];
  const lines = [
    { code: '2110', amount: 28000 }, { code: '2120', amount: 260000 },
    { code: '1010', amount: 550 },
  ];
  const rows = buildCoaRows(accounts, lines, { status: 'active' });
  assert.deepEqual(rows.map(r => r.account.code), ['1010', '2100', '2110', '2120']);
  assert.equal(rows.find(r => r.account.code === '2100')!.balance, 288000);
  assert.equal(rows.find(r => r.account.code === '2110')!.depth, 1);
  assert.equal(buildCoaRows(accounts, lines, { search: 'ahmer' }).length, 1);
  assert.equal(buildCoaRows(accounts, lines, { type: 'Bank', status: 'active' }).length, 1);
  assert.equal(buildCoaRows(accounts, lines, { status: 'archived' }).length, 1);
});

test('Reports center catalogue, search, favorites, recent', () => {
  const names = REPORT_CATALOGUE.map(r => r.id);
  for (const id of ['profit & loss', 'balance sheet', 'balance sheet setup', 'cash flow', 'chart of accounts',
    'sales', 'product detail', 'expenses', 'vendor ledger', 'stock / dead level', 'customer ledger']) {
    assert.ok(names.includes(id), id);
  }
  assert.equal(searchReports(REPORT_CATALOGUE, 'cash flow')[0].id, 'cash flow');
  assert.equal(searchReports(REPORT_CATALOGUE, 'vendor')[0].id, 'vendor ledger');
  assert.ok(searchReports(REPORT_CATALOGUE, 'balance').some(r => r.id === 'balance sheet'));
  assert.ok(groupReports(REPORT_CATALOGUE).some(g => g.category === 'Business overview'));
  assert.ok(!visibleReports(false).some(r => r.adminOnly));
  assert.deepEqual(toggleFavorite(['sales'], 'sales'), []);
  assert.deepEqual(pushRecent(['sales', 'expenses'], 'expenses'), ['expenses', 'sales']);
});

test('dashboard loans: term loans listed, receivable collection is not a loan/payable', () => {
  const payables = computePayables({
    today: '2026-12-14',
    openingEntries: [{
      id: 'e1', shopId: 's', accountCode: '2110', accountName: 'Term Loan',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable', amount: 28000,
      openingDate: '2026-09-20', counterpartyName: 'Basit', status: 'posted',
    } as any],
    fundAdditions: [
      { id: 'f1', amount: 3000, sourceType: 'receivableReceived', sourceName: 'Hostelcity loan Receivaed', status: 'posted', occurredAt: '2026-12-13' } as any,
      { id: 'f2', amount: 5000, sourceType: 'loanReceived', sourceName: 'Lender', status: 'posted', occurredAt: '2026-12-01' } as any,
    ],
  });
  assert.equal(payables.total, 33000);
  const loans = payables.items.filter(i => isLoanPayable(i));
  assert.deepEqual(loans.map(i => i.person).sort(), ['Basit', 'Lender']);
});

test('receivableReceived accounting: asset reduction, not P&L/liability', () => {
  const t = fundAccountingTreatment('receivableReceived');
  assert.equal(t.inProfitLoss, false);
  assert.match(t.section, /Receivables/);
  assert.match(validateFundAddition({ amount: 3000, sourceType: 'receivableReceived', sourceName: '', note: '' })!, /Source name/);
  assert.equal(validateFundAddition({ amount: 3000, sourceType: 'receivableReceived', sourceName: 'X', note: '' }), null);
});

test('Balance Sheet: Rs 3000 receivable received reduces assets, no loan liability', () => {
  const base: any = {
    shopId: 's', shopName: 'Moon Vapes Hostel City', isOwnShop: true,
    financeAccounts: [{
      id: 'online', name: 'Talha Khayyam Shop Online', type: 'primaryOnline',
      accountClass: 'online', balance: 550, ownerShopId: 's',
    }],
    financeTransactions: [], products: [], customers: [], bills: [],
    openingEntries: [], partners: [], liabilityPayments: [], liabilityCharges: [],
    chartOfAccounts: [], coaMappings: [], currentYearProfit: 0,
  };
  const asLoan = computeBalanceSheet({
    ...base,
    fundAdditions: [{ id: 'f1', amount: 3000, sourceType: 'loanReceived', sourceName: 'Hostelcity loan Receivaed', accountName: 'Online', occurredAt: '2026-12-13', status: 'posted' }],
  }, '2026-12-14');
  assert.equal(asLoan.totalLiabilities, 3000);
  const asReceivable = computeBalanceSheet({
    ...base,
    fundAdditions: [{ id: 'f1', amount: 3000, sourceType: 'receivableReceived', sourceName: 'Hostelcity loan Receivaed', accountName: 'Online', occurredAt: '2026-12-13', status: 'posted' }],
  }, '2026-12-14');
  assert.equal(asReceivable.totalLiabilities, 0);
  const line = asReceivable.lines.find(l => l.key === 'fund-receivable-received')!;
  assert.equal(line.amount, -3000);
  assert.equal(line.section, 'currentAssets');
  // Cash/online line identical in both: correction has no cash effect.
  const cash = (r: any) => r.lines.filter((l: any) => l.code === '1010').reduce((s: number, l: any) => s + l.amount, 0);
  assert.equal(cash(asLoan), cash(asReceivable));
});

test('every report separate: P&L, Balance Sheet, Sales/Product/Expense Detail', () => {
  const byId = new Map(REPORT_CATALOGUE.map(r => [r.id, r]));
  assert.equal(byId.get('sales')!.name, 'Sales Detail');
  assert.equal(byId.get('product detail')!.name, 'Product Detail');
  assert.equal(byId.get('expenses')!.name, 'Expense Detail');
  assert.match(byId.get('profit & loss')!.description, /statement only/);
  assert.match(byId.get('balance sheet')!.description, /statement only/);
  assert.equal(searchReports(REPORT_CATALOGUE, 'sales detail')[0].id, 'sales');
  assert.equal(searchReports(REPORT_CATALOGUE, 'product detail')[0].id, 'product detail');
  assert.equal(searchReports(REPORT_CATALOGUE, 'expense detail')[0].id, 'expenses');
  assert.equal(searchReports(REPORT_CATALOGUE, 'balance sheet setup')[0].id, 'balance sheet setup');
});

test('COA opening balance type derives long-term loan and other BS types', () => {
  assert.equal(coaOpeningAccountType({
    code: '2190', name: 'Loan Payable — New Lender',
    section: 'nonCurrentLiabilities', accountClass: 'Long-term Loans',
  }), 'loanPayable');
  assert.equal(coaOpeningAccountType({
    code: '2040', name: 'Accounts Payable — Zain',
    section: 'currentLiabilities', accountClass: 'Accounts Payable',
  }), 'vendorPayable');
  assert.equal(coaOpeningAccountType({
    code: '1300', name: 'Security Deposit',
    section: 'fixedAssets', accountClass: 'Other Asset',
  }), 'securityDeposit');
  assert.equal(coaOpeningAccountType({
    code: '3010', name: 'Partner Capital — Talha',
    section: 'equity', accountClass: 'Partner Capital',
  }), 'partnerCapital');
});
