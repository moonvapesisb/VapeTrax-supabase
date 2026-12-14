import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePayables, loanGroup, summarizeLoans } from '../payablesCalc';
import { isLoanPayable } from '../coaCalc';
import {
  barakahuBalanceSheetTemplate, hostelcityBalanceSheetTemplate,
} from '../balanceSheetCalc';

const loansOf = (p: ReturnType<typeof computePayables>) =>
  p.items.filter(i => isLoanPayable(i));

test('Barakahu draft: all five term loans, long-term subtotal, Zain vendor excluded', () => {
  const t = barakahuBalanceSheetTemplate('barakahu');
  const p = computePayables({ openingEntries: t.entries, today: '2026-12-14' });
  const s = summarizeLoans(loansOf(p));
  assert.deepEqual(s.longTerm.map(i => [i.person, i.amount]).sort(),
    [['AbdurRafay', 55000], ['Ahmer', 260000], ['Arslan', 200000],
     ['Basit', 28000], ['Fawad Bhai', 130000]].sort());
  assert.equal(s.longTermTotal, 673000);
  assert.equal(s.currentTotal, 0);
  assert.equal(s.total, 673000);
  assert.ok(!s.loans.some(i => i.person === 'Zain'));
  // Loans + other payables reconcile to Payable Total.
  assert.equal(s.total + (p.total - s.total), p.total);
  assert.equal(p.total, 673000 + 44810 + 3000);
});

test('Hostelcity Talha/Abdur term loans with principal and paid from ledger', () => {
  const t = hostelcityBalanceSheetTemplate('hostelcity');
  const p = computePayables({ openingEntries: t.entries, today: '2026-12-14' });
  const s = summarizeLoans(loansOf(p));
  assert.deepEqual(s.longTerm.map(i => i.person).sort(), ['AbdurRafay', 'Talha']);
  assert.equal(s.longTermTotal, 135321.36);
  const talha = s.loans.find(i => i.person === 'Talha')!;
  assert.equal(talha.originalAmount, 243780);
  assert.equal(talha.paidAmount, 122658.64);
  assert.equal(talha.amount, 121121.36);
  assert.equal(talha.entries.at(-1)?.runningTotal, 121121.36);
  assert.equal(loanGroup(talha), 'longTerm');
});

test('current loans: Add Funds, person, finance and COA; mapped COA not double-counted', () => {
  const p = computePayables({
    today: '2026-12-14',
    fundAdditions: [{
      id: 'f1', amount: 50000, sourceType: 'loanReceived', sourceName: 'Lender A',
      status: 'posted', occurredAt: '2026-12-01', dueDate: '2026-12-10',
    } as any],
    financeAccounts: [{
      id: 'fin1', name: 'Loan Payable — Lender B', accountClass: 'currentLiability',
      balance: -20000, counterpartyName: 'Lender B', createdAt: '2026-11-01',
    }],
    liabilityCharges: [
      { id: 'c1', sourceType: 'person', sourceId: 'Lender C', sourceLabel: 'Lender C',
        amount: 7000, chargeDate: '2026-12-05', status: 'posted' },
      { id: 'c2', sourceType: 'coaAccount', sourceId: 'coa-current',
        sourceLabel: 'Current Loan — Lender D', amount: 3000,
        chargeDate: '2026-12-06', status: 'posted' },
    ],
    liabilityPayments: [
      { id: 'pay1', targetType: 'fundAddition', targetId: 'f1', amount: 10000,
        paymentDate: '2026-12-12', status: 'posted' },
    ] as any,
    chartOfAccounts: [
      { id: 'coa-current', code: '2050', name: 'Current Loan — Lender D',
        statement: 'balanceSheet', section: 'currentLiabilities',
        accountClass: 'Loans', openingBalance: 4000, counterpartyName: 'Lender D',
        isActive: true },
      { id: 'coa-long', code: '2190', name: 'Term Loan — Lender E',
        statement: 'balanceSheet', section: 'nonCurrentLiabilities',
        accountClass: 'Term Loans', openingBalance: 90000,
        counterpartyName: 'Lender E', isActive: true },
      { id: 'coa-mapped', code: '2110', name: 'Term Loan — Basit',
        statement: 'balanceSheet', section: 'nonCurrentLiabilities',
        accountClass: 'Term Loans', openingBalance: 28000,
        counterpartyName: 'Basit', isActive: true },
    ],
    coaMappings: [{ id: 'm1', coaId: 'coa-mapped', sourceType: 'openingEntry',
      sourceId: 'e-basit', isActive: true }],
    openingEntries: [{
      id: 'e-basit', shopId: 's', accountCode: '2110',
      accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable', amount: 28000,
      openingDate: '2026-09-20', counterpartyName: 'Basit', status: 'posted',
    } as any],
  });
  const s = summarizeLoans(loansOf(p));
  assert.deepEqual(s.current.map(i => i.person).sort(),
    ['Lender A', 'Lender B', 'Lender C', 'Lender D']);
  assert.deepEqual(s.longTerm.map(i => i.person).sort(), ['Basit', 'Lender E']);
  const a = s.loans.find(i => i.person === 'Lender A')!;
  assert.equal(a.originalAmount, 50000);
  assert.equal(a.paidAmount, 10000);
  assert.equal(a.amount, 40000);
  assert.equal(a.overdue, true);
  assert.equal(a.dueDate, '2026-12-10');
  const d = s.loans.find(i => i.person === 'Lender D')!;
  assert.equal(d.originalAmount, 7000); // COA opening 4000 + charge 3000
  assert.equal(d.amount, 7000);
  assert.equal(s.currentTotal, 40000 + 20000 + 7000 + 7000);
  assert.equal(s.longTermTotal, 90000 + 28000); // mapped COA counted once via opening
  assert.equal(s.total, p.total);
});
