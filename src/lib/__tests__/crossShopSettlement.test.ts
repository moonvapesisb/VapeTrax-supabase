import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settlementMaxAmount } from '../crossShopSettlementCalc';

const source = { id: 'primary', name: 'Primary Online', accountClass: 'online', balance: 2450 };
const otherShop = {
  shopId: 'hostelcity', shopName: 'Moon Vapes Hostel City',
  interPayable: { id: 'pay', name: 'Hostelcity Payable', outstanding: 123035 },
  interReceivable: { id: 'rec', name: 'Barakahu Receivable', outstanding: 123035 },
  beneficiaries: [],
};
const talha = {
  targetType: 'openingEntry' as const, targetId: 'talha-loan',
  label: 'Term Loan — Talha', category: 'Long-term Loans / Term Loans',
  outstanding: 121121.36,
};

test('Rs 300 case: max is source balance, every cap above 300', () => {
  assert.equal(settlementMaxAmount({ source, otherShop, beneficiary: talha }), 2450);
});

test('beneficiary outstanding caps the settlement', () => {
  assert.equal(settlementMaxAmount({
    source: { ...source, balance: 999999 }, otherShop,
    beneficiary: { ...talha, outstanding: 300 },
  }), 300);
});

test('editing adds its own amount back to each cap it used', () => {
  const editing = {
    id: 's1', payingShopId: 'barakahu', otherShopId: 'hostelcity',
    sourceAccountId: 'primary', interPayableAccountId: 'pay',
    interReceivableAccountId: 'rec',
    beneficiaryTargetType: 'openingEntry' as const,
    beneficiaryTargetId: 'talha-loan', amount: 300,
    settlementDate: '2026-12-16', status: 'posted' as const, revision: 1,
  };
  // Live balances after the Rs 300 settlement.
  assert.equal(settlementMaxAmount({
    source: { ...source, balance: 2150 },
    otherShop: {
      ...otherShop,
      interPayable: { ...otherShop.interPayable, outstanding: 122735 },
      interReceivable: { ...otherShop.interReceivable, outstanding: 122735 },
    },
    beneficiary: { ...talha, outstanding: 120821.36 },
    editing,
  }), 2450);
});

test('missing inter-shop account settles nothing', () => {
  assert.equal(settlementMaxAmount({
    source, beneficiary: talha,
    otherShop: { ...otherShop, interPayable: null },
  }), 0);
});
