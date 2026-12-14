import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCreditWaiver } from '../creditWaiversCalc';
import { getCreditTotals } from '../credits';
import { buildCustomerLedger, summarizeCustomer } from '../customerLedger';
import { buildCreditEntries, summarizeCredit } from '../saleItems';
import { computeProfitLoss } from '../profitLoss';

test('waiver validation: whole rupees, reason, not above balance', () => {
  assert.equal(validateCreditWaiver({ amount: 36, reason: 'Nov waived', customerBalance: 1116 }), null);
  assert.match(validateCreditWaiver({ amount: 0, reason: 'x', customerBalance: 1116 })!, /greater than 0/);
  assert.match(validateCreditWaiver({ amount: 36.5, reason: 'x', customerBalance: 1116 })!, /whole rupees/);
  assert.match(validateCreditWaiver({ amount: 36, reason: ' ', customerBalance: 1116 })!, /reason is required/);
  assert.match(validateCreditWaiver({ amount: 1117, reason: 'x', customerBalance: 1116 })!, /more than/);
  // Editing: current balance 1080 + old waiver 36 allows up to 1116.
  assert.equal(validateCreditWaiver({
    amount: 100, reason: 'x', customerBalance: 1080, editingAmount: 36,
  }), null);
  assert.match(validateCreditWaiver({
    amount: 1117, reason: 'x', customerBalance: 1080, editingAmount: 36,
  })!, /more than/);
});

test('credit totals: waiver reduces balance, never counts as paid', () => {
  const totals = getCreditTotals([
    { transactionType: 'given', amount: 1116 },
    { transactionType: 'taken', amount: 0 },
    { transactionType: 'waiver', amount: 36 },
  ]);
  assert.equal(totals.totalGiven, 1116);
  assert.equal(totals.totalTaken, 0);
  assert.equal(totals.totalWaived, 36);
  assert.equal(totals.netBalance, 1080);
});

test('customer ledger: Sabtain 1116 taken, 36 waived, 1080 balance', () => {
  const lines = buildCustomerLedger([], [
    { id: 'g1', transactionType: 'given', amount: 1116, description: 'Credit given', _date: new Date('2026-12-12T12:00:00+05:00') },
    { id: 'waiver:w1', transactionType: 'waiver', amount: 36, description: 'Credit waived — November waived', _date: new Date('2026-12-14T12:00:00+05:00') },
  ]);
  assert.equal(lines[1].kind, 'waiver');
  assert.equal(lines[1].waived, 36);
  assert.equal(lines[1].credit, 0);
  assert.equal(lines[1].balance, 1080);
  const summary = summarizeCustomer({ id: 'c1', name: 'Sabtain' }, lines, true);
  assert.equal(summary.totalTaken, 1116);
  assert.equal(summary.totalPaid, 0);
  assert.equal(summary.totalWaived, 36);
  assert.equal(summary.balance, 1080);
  assert.equal(summary.totalTaken - summary.totalPaid - summary.totalWaived, summary.balance);
});

test('credit history summary: waived separate from paid', () => {
  const entries = buildCreditEntries([
    { id: 'g1', transactionType: 'given', amount: 1116, _date: new Date('2026-12-12T12:00:00') },
    { id: 'waiver:w1', transactionType: 'waiver', amount: 36, _date: new Date('2026-12-14T12:00:00') },
  ], []);
  const summary = summarizeCredit(entries, '2026-12');
  assert.equal(summary.totalTaken, 1116);
  assert.equal(summary.totalPaid, 0);
  assert.equal(summary.totalWaived, 36);
  assert.equal(summary.monthWaived, 36);
  assert.equal(summary.balance, 1080);
});

test('P&L: Credit Waiver is non-cash operating expense', () => {
  const result = computeProfitLoss([], [{
    id: 'waiver-exp:w1', category: 'Credit Waiver', amount: 36,
    description: 'Credit waiver — Sabtain: November waived',
    expenseDate: '2026-12-14T12:00:00+05:00',
    paidFromAccountId: null, creditWaiverId: 'w1',
  }], [], new Set(), [], { startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.equal(result.creditWaiver, 36);
  assert.equal(result.operatingExpenses, 36);
  assert.equal(result.netProfit, -36);
  const ledger = result.ledgers[result.categories[0].ledgerKey];
  assert.ok(ledger, 'credit waiver ledger exists');
  assert.equal(ledger.entries[0].source, 'Credit Waiver');
  assert.equal(ledger.entries[0].paymentOrStatus, 'Non-cash / no account');
});
