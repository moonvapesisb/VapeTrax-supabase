import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterFundAdditions, fundAccountingTreatment, validateFundAddition,
  type FundAdditionLike as FundAddition,
} from '../fundAdditionsCalc';

test('accounting: only Other Income hits P&L', () => {
  assert.equal(fundAccountingTreatment('otherIncome').inProfitLoss, true);
  assert.equal(fundAccountingTreatment('ownerCapital').section, 'Owner Capital (Equity)');
  assert.match(fundAccountingTreatment('loanReceived').section, /Liability/);
  assert.match(fundAccountingTreatment('customerAdvance').section, /Liability/);
  assert.equal(fundAccountingTreatment('other').inProfitLoss, false);
});

test('validation: whole rupees, loan/advance source, other note', () => {
  assert.match(validateFundAddition({ amount: 0, sourceType: 'ownerCapital', sourceName: '', note: '' })!, /whole/);
  assert.match(validateFundAddition({ amount: 10.5, sourceType: 'ownerCapital', sourceName: '', note: '' })!, /whole/);
  assert.match(validateFundAddition({ amount: 100, sourceType: 'loanReceived', sourceName: '', note: '' })!, /Source name/);
  assert.match(validateFundAddition({ amount: 100, sourceType: 'other', sourceName: '', note: '' })!, /note/);
  assert.equal(validateFundAddition({ amount: 100, sourceType: 'ownerCapital', sourceName: '', note: '' }), null);
});

const row = (patch: Partial<FundAddition>): FundAddition => ({
  id: 'f1', accountId: 'a', accountName: 'Shop Cash', amount: 100,
  sourceType: 'ownerCapital', sourceName: 'Talha', reference: null, note: null,
  status: 'posted', actorName: 'Admin', occurredAt: '2026-12-13T00:00:00Z',
  ...patch,
});

test('history filter by source/status/search', () => {
  const rows = [row({}), row({ id: 'f2', sourceType: 'loanReceived', status: 'reversed', sourceName: 'Bank' })];
  assert.equal(filterFundAdditions(rows, { sourceType: 'loanReceived', status: 'all', search: '' }).length, 1);
  assert.equal(filterFundAdditions(rows, { sourceType: 'all', status: 'posted', search: 'talha' }).length, 1);
  assert.equal(filterFundAdditions(rows, { sourceType: 'all', status: 'all', search: 'zzz' }).length, 0);
});
