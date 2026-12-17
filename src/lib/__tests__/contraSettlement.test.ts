import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getCreditTotals, getCreditBalanceDelta } from '../credits';

test('contra settlement reduces credit balance, never cash taken', () => {
  const totals = getCreditTotals([
    { transactionType: 'given', amount: 2200 },
    { transactionType: 'contraSettlement', amount: 2200 },
  ]);
  assert.equal(totals.totalTaken, 0);
  assert.equal(totals.totalContra, 2200);
  assert.equal(totals.netBalance, 0);
  assert.equal(getCreditBalanceDelta('contraSettlement', 2200), -2200);
});

test('waiver and contra together clear exactly once in totals', () => {
  const totals = getCreditTotals([
    { transactionType: 'given', amount: 4400 },
    { transactionType: 'waiver', amount: 2200 },
    { transactionType: 'contraSettlement', amount: 2200 },
  ]);
  assert.equal(totals.netBalance, 0);
});
