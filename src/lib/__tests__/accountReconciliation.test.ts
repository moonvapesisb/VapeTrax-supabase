import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cashDifference, denominationTotal, differenceLabel, exchangeFee,
  expectedClosing,
} from '../accountReconciliationCalc';

describe('account reconciliation calculations', () => {
  it('opening + sale - expense - customer cash = expected closing', () => {
    const expected = expectedClosing({
      openingBalance: 10000, cashSales: 9150, splitCashSales: 500,
      creditCashReceived: 1800, customerCashIn: 0, customerCashOut: 2000,
      transfersIn: 0, transfersOut: 10000, cashExpenses: 700,
      cashBillPayments: 0, expenseReversals: 0, payouts: 0, returns: 0,
      adjustments: 0, otherIn: 0, otherOut: 0,
    });
    assert.equal(expected, 8750);
  });

  it('short and excess differences are signed and labelled', () => {
    assert.equal(cashDifference(8750, 8700), -50);
    assert.match(differenceLabel(-50), /Short by Rs 50/);
    assert.equal(cashDifference(8750, 8800), 50);
    assert.match(differenceLabel(50), /Excess by Rs 50/);
    assert.match(differenceLabel(0), /Reconciled/);
  });

  it('denomination counter totals notes and coins', () => {
    assert.equal(
      denominationTotal({ '5000': 1, '1000': 3, '500': 1, '100': 2, coins: 35 }),
      8735,
    );
    assert.equal(denominationTotal({}), 0);
  });

  it('exchange fee: equal is zero, gain positive, shortfall negative', () => {
    assert.equal(exchangeFee('giveCashReceiveOnline', 2000, 2000), 0);
    assert.equal(exchangeFee('giveCashReceiveOnline', 2000, 2050), 50);
    assert.equal(exchangeFee('giveCashReceiveOnline', 2000, 1950), -50);
    assert.equal(exchangeFee('receiveCashSendOnline', 2050, 2000), 50);
    assert.equal(exchangeFee('receiveCashSendOnline', 1950, 2000), -50);
  });
});
