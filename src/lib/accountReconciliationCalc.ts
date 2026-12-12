// Pure Account Reconciliation calculations (no Supabase import, unit-tested).

export type ExchangeDirection = 'giveCashReceiveOnline' | 'receiveCashSendOnline';

export const DENOMINATIONS = [5000, 1000, 500, 100, 50, 20, 10] as const;

export function denominationTotal(counts: Record<string, number>): number {
  let total = 0;
  for (const d of DENOMINATIONS) total += d * (Number(counts[String(d)]) || 0);
  total += Number(counts.coins) || 0;
  return total;
}

/** counted - expected: negative = short, positive = excess. */
export function cashDifference(expected: number, counted: number): number {
  return counted - expected;
}

export function differenceLabel(difference: number): string {
  if (difference === 0) return 'Reconciled — no difference';
  return difference < 0
    ? `Short by Rs ${Math.abs(difference).toLocaleString('en-PK')}`
    : `Excess by Rs ${difference.toLocaleString('en-PK')}`;
}

/** Shop gain from an exchange: >0 other income, <0 fee/discount expense. */
export function exchangeFee(
  direction: ExchangeDirection, cashAmount: number, onlineAmount: number,
): number {
  return direction === 'giveCashReceiveOnline'
    ? onlineAmount - cashAmount
    : cashAmount - onlineAmount;
}

/** Expected closing from breakdown parts (mirrors the SQL preview). */
export interface ExpectedClosingParts {
  openingBalance: number; cashSales: number; splitCashSales: number;
  creditCashReceived: number; fundsAdded?: number; customerCashIn: number; customerCashOut: number;
  transfersIn: number; transfersOut: number; cashExpenses: number;
  cashBillPayments: number; expenseReversals: number; payouts: number;
  returns: number; adjustments: number; otherIn: number; otherOut: number;
}

export function expectedClosing(b: ExpectedClosingParts): number {
  return b.openingBalance
    + b.cashSales + b.splitCashSales + b.creditCashReceived + (b.fundsAdded || 0)
    + b.customerCashIn + b.transfersIn + b.expenseReversals
    + b.adjustments + b.otherIn
    - b.customerCashOut - b.transfersOut - b.cashExpenses
    - b.cashBillPayments - b.payouts - b.returns - b.otherOut;
}

