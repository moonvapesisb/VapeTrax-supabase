import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerLedger, summarizeCustomer, computeAllowanceMonth,
  allowanceCartWarning, allowanceExpenseFor, pktMonthKey, pktDayKey, ALLOWANCE_PRESETS,
  type AllowanceProfile,
} from '../customerLedger';

const refill = (ml: number, pricePerMl = 100) => ({
  productName: 'Flaunt Mint', category: 'e-liquid', saleType: 'refill',
  refillAmount: ml, quantity: 1, unitPrice: ml * pricePerMl, totalPrice: ml * pricePerMl,
});
const coil = (price = 800, category?: string) => ({
  productName: 'Caliburn G3 Coil', ...(category ? { category } : {}),
  saleType: 'regular', quantity: 1, unitPrice: price, totalPrice: price,
});
const creditSale = (id: string, date: Date, items: any[]) => ({
  id, paymentMethod: 'credit', _date: date, items,
  totalAmount: items.reduce((a, i) => a + i.totalPrice, 0),
});

const sabtain: AllowanceProfile = {
  id: 'a1', shopId: 'shop1', customerId: 'c-sabtain', employeeName: 'Sabtain', employeeKey: 'sabtain',
  monthlyMlAllowance: 20, coilBenefitType: 'free', coilMonthlyLimit: 1,
  coilPrice: 0, isActive: true, notes: null, overuseChargeMode: 'sale_price',
};
const talha: AllowanceProfile = {
  ...sabtain, id: 'a2', customerId: 'c-talha', employeeName: 'Talha', employeeKey: 'talha',
  coilBenefitType: 'discounted', coilPrice: 500,
};

test('customer ledger: cash sale debit=credit, credit stays, payment reduces, running balance', () => {
  const sales = [
    { id: 's1', paymentMethod: 'cash', totalAmount: 3000, _date: new Date('2026-12-01T10:00:00+05:00'), items: [refill(10)] },
    creditSale('s2', new Date('2026-12-02T10:00:00+05:00'), [refill(10)]),
    { id: 's3', paymentMethod: 'split', totalAmount: 2850, splitAmounts: { cash: 2600, credit: 250 },
      _date: new Date('2026-12-03T10:00:00+05:00'), items: [coil(2850, 'coil')] },
    { id: 's4', paymentMethod: 'return', totalAmount: 500, _date: new Date('2026-12-04T10:00:00+05:00'), items: [] },
  ];
  const manual = [
    { id: 'm1', transactionType: 'given', amount: 100, _date: new Date('2026-11-20T10:00:00+05:00') },
    { id: 'm2', transactionType: 'taken', amount: 400, _date: new Date('2026-12-05T10:00:00+05:00') },
  ];
  const lines = buildCustomerLedger(sales, manual);
  assert.equal(lines.length, 5); // return excluded
  assert.equal(lines[0].balance, 100); // manual given first
  const cash = lines.find(l => l.receiptId === 's1')!;
  assert.equal(cash.debit, 3000); assert.equal(cash.credit, 3000);
  assert.equal(cash.items[0].ml, 10);
  const split = lines.find(l => l.receiptId === 's3')!;
  assert.equal(split.debit, 2850); assert.equal(split.credit, 2600);
  assert.equal(lines[lines.length - 1].balance, 100 + 0 + 1000 + 250 - 400);
  const sum = summarizeCustomer({ id: 'c1', name: 'Sabtain', phone: '03' }, lines, true);
  assert.equal(sum.balance, 950); assert.equal(sum.isEmployee, true);
  assert.equal(sum.totalTaken, 100 + 3000 + 1000 + 2850);
  assert.equal(sum.totalPaid, 3000 + 2600 + 400);
});

test('Sabtain allowance: 20ml + 1 free coil, overuse valued at receipt price', () => {
  const sales = [
    creditSale('a', new Date('2026-12-02T12:00:00+05:00'), [refill(10)]),
    creditSale('b', new Date('2026-12-10T12:00:00+05:00'), [refill(15), coil(800, 'coil')]),
    creditSale('c', new Date('2026-12-20T12:00:00+05:00'), [coil(800, 'coil')]),
    // cash purchase is not allowance usage
    { id: 'd', paymentMethod: 'cash', totalAmount: 1000, _date: new Date('2026-12-21T12:00:00+05:00'), items: [refill(10)] },
    // previous month does not count
    creditSale('e', new Date('2026-11-30T12:00:00+05:00'), [refill(20)]),
  ];
  const m = computeAllowanceMonth(sabtain, sales, [], '2026-12');
  assert.equal(m.mlUsed, 25); assert.equal(m.mlRemaining, 0); assert.equal(m.mlOver, 5);
  assert.equal(m.mlWithinValue, 2000); // 20ml x Rs100
  assert.equal(m.mlOverValue, 500); // 5ml over x Rs100, still owed
  assert.equal(m.coilsUsed, 2); assert.equal(m.coilsOver, 1);
  assert.equal(m.coilBenefitCharge, 0); // free benefit coil
  assert.equal(m.coilOverCharge, 800); // over coil at receipt/selling price
  assert.equal(m.coilPayable, 800);
  assert.equal(m.totalCharge, 1300);
  assert.equal(m.totalPayable, 1300);
  // crossing receipt splits within/over exactly
  const crossing = m.entries.find(e => e.id === 'sale:b')!;
  assert.equal(crossing.mlWithin, 10); assert.equal(crossing.coilsWithin, 1);
  assert.equal(crossing.mlOver, 5); assert.equal(crossing.chargeRate, 100);
  assert.equal(crossing.overCharge, 500);
  const overCoil = m.entries.find(e => e.id === 'sale:c')!;
  assert.equal(overCoil.coilsOver, 1); assert.equal(overCoil.chargeRate, 800);
  assert.equal(overCoil.overCharge, 800);
});

test('Sabtain December example: 32/20ml, 12 over x Rs20 = Rs240 charge', () => {
  const manual = [
    { id: 'd9', allowanceId: 'a1', customerId: 'c-sabtain', usageDate: '2026-12-09',
      kind: 'ml' as const, quantity: 27, productName: 'Flaunt', amountPayable: 140,
      withinQuantity: 20, overQuantity: 7, chargeRate: 20,
      benefitCharge: 0, overCharge: 140, note: null },
    { id: 'd10', allowanceId: 'a1', customerId: 'c-sabtain', usageDate: '2026-12-10',
      kind: 'ml' as const, quantity: 2, productName: 'Flaunt', amountPayable: 40,
      withinQuantity: 0, overQuantity: 2, chargeRate: 20,
      benefitCharge: 0, overCharge: 40, note: null },
    { id: 'd12', allowanceId: 'a1', customerId: 'c-sabtain', usageDate: '2026-12-12',
      kind: 'ml' as const, quantity: 3, productName: 'Flaunt', amountPayable: 60,
      withinQuantity: 0, overQuantity: 3, chargeRate: 20,
      benefitCharge: 0, overCharge: 60, note: null },
    { id: 'coil', allowanceId: 'a1', customerId: 'c-sabtain', usageDate: '2026-12-09',
      kind: 'coil' as const, quantity: 1, productName: 'G3 Coil', amountPayable: 0,
      withinQuantity: 1, overQuantity: 0, chargeRate: 0,
      benefitCharge: 0, overCharge: 0, note: null },
  ];
  const m = computeAllowanceMonth(sabtain, [], manual, '2026-12');
  assert.equal(m.mlUsed, 32); assert.equal(m.mlOver, 12);
  assert.equal(m.mlOverValue, 240); assert.equal(m.totalCharge, 240);
  assert.equal(m.totalPayable, 240); assert.equal(m.coilsUsed, 1);
  assert.deepEqual(m.entries.filter(e => e.ml > 0).map(e => e.overCharge), [140, 40, 60]);
});

test('Talha allowance: coil payable Rs 500, manual coil usage, presets', () => {
  assert.equal(ALLOWANCE_PRESETS.sabtain.coilPrice, 0);
  assert.equal(ALLOWANCE_PRESETS.talha.coilPrice, 500);
  assert.match('Sabtain', ALLOWANCE_PRESETS.sabtain.match);
  const manual = [{
    id: 'u1', allowanceId: 'a2', customerId: 'c-talha', usageDate: '2026-12-05',
    kind: 'coil' as const, quantity: 1, productName: 'XLIM Coil',
    amountPayable: 500, note: null,
  }];
  const m = computeAllowanceMonth(talha, [
    creditSale('a', new Date('2026-12-03T12:00:00+05:00'), [refill(5)]),
  ], manual, '2026-12');
  assert.equal(m.mlUsed, 5); assert.equal(m.mlRemaining, 15);
  assert.equal(m.coilsUsed, 1); assert.equal(m.coilsRemaining, 0);
  assert.equal(m.coilPayable, 500); assert.equal(m.totalPayable, 500);
  // derived discounted coil also charges 500, not full receipt price
  const m2 = computeAllowanceMonth(talha, [
    creditSale('x', new Date('2026-12-03T12:00:00+05:00'), [coil(990, 'coil')]),
  ], [], '2026-12');
  assert.equal(m2.coilPayable, 500);
});

test('coil detection fallback: product category map, then name; device not coil', () => {
  const cats = new Map([['p1', 'coil'], ['p2', 'device']]);
  const sales = [creditSale('a', new Date('2026-12-03T12:00:00+05:00'), [
    { productId: 'p1', productName: 'OXVA 0.6', saleType: 'regular', quantity: 1, unitPrice: 800, totalPrice: 800 },
    { productId: 'p2', productName: 'Xlim Pro Coil Edition Device', saleType: 'regular', quantity: 1, unitPrice: 4000, totalPrice: 4000 },
    { productName: 'Argus Pod', saleType: 'regular', quantity: 2, unitPrice: 700, totalPrice: 1400 },
  ])];
  const m = computeAllowanceMonth(sabtain, sales, [], '2026-12', cats);
  assert.equal(m.coilsUsed, 3); // p1 + 2 pods by name, device excluded
});

test('Pakistan month boundary and cart warning', () => {
  // 2026-12-31 20:30 UTC = 2027-01-01 01:30 PKT -> January allowance
  const d = new Date('2026-12-31T20:30:00Z');
  assert.equal(pktDayKey(d), '2027-01-01');
  assert.equal(pktMonthKey(d), '2027-01');
  const dec = computeAllowanceMonth(sabtain, [creditSale('a', d, [refill(10)])], [], '2026-12');
  const jan = computeAllowanceMonth(sabtain, [creditSale('a', d, [refill(10)])], [], '2027-01');
  assert.equal(dec.mlUsed, 0); assert.equal(jan.mlUsed, 10);
  const warn = allowanceCartWarning(jan, 15, 2);
  assert.match(warn!, /5ml over allowance/);
  assert.match(warn!, /coil benefit/);
  assert.equal(allowanceCartWarning(jan, 5, 1), null);
});

test('allowance expense at cost only: ml, Sabtain coil, Talha 500+150, cost missing', () => {
  // ml within allowance x unitCostPerMl (not Rs100/ml sale price)
  assert.deepEqual(allowanceExpenseFor({ kind: 'ml', withinQuantity: 10, unitCostPerMl: 50 }),
    { amount: 500, costMissing: false });
  // Sabtain free coil: full coil cost
  assert.deepEqual(allowanceExpenseFor({ kind: 'coil', withinQuantity: 1, costPrice: 650, coilPrice: 0 }),
    { amount: 650, costMissing: false });
  // Talha coil: cost 650 - 500 payable = 150 allowance expense
  assert.deepEqual(allowanceExpenseFor({ kind: 'coil', withinQuantity: 1, costPrice: 650, coilPrice: 500 }),
    { amount: 150, costMissing: false });
  // cost below payable floors at 0; over-allowance portion not expense
  assert.equal(allowanceExpenseFor({ kind: 'coil', withinQuantity: 1, costPrice: 400, coilPrice: 500 }).amount, 0);
  assert.deepEqual(allowanceExpenseFor({ kind: 'ml', withinQuantity: 0, unitCostPerMl: 50 }),
    { amount: 0, costMissing: false });
  // cost missing: Rs 0 + flag, never selling-price fallback
  assert.deepEqual(allowanceExpenseFor({ kind: 'ml', withinQuantity: 5, unitCostPerMl: null }),
    { amount: 0, costMissing: true });
  assert.deepEqual(allowanceExpenseFor({ kind: 'coil', withinQuantity: 1, costPrice: 0, coilPrice: 0 }),
    { amount: 0, costMissing: true });
  // month total flows from manual usage entries
  const m = computeAllowanceMonth(talha, [], [{
    id: 'u1', allowanceId: 'a2', customerId: 'c-talha', usageDate: '2026-12-05',
    kind: 'coil', quantity: 1, productName: 'G3 Coil', amountPayable: 500,
    allowanceExpenseAmount: 150, costMissing: false, note: null,
  }], '2026-12');
  assert.equal(m.allowanceExpenseTotal, 150);
  assert.equal(m.costMissingCount, 0);
});


test('custom overcharge: receipt over ml/coil uses admin rates, not sale price', () => {
  const customSabtain: AllowanceProfile = {
    ...sabtain, overuseChargeMode: 'custom',
    customOverMlRate: 10, customOverCoilAmount: 500,
  };
  const m = computeAllowanceMonth(customSabtain, [
    creditSale('a', new Date('2026-12-02T12:00:00+05:00'), [refill(25, 20)]),
    creditSale('b', new Date('2026-12-03T12:00:00+05:00'), [coil(800, 'coil'), coil(800, 'coil')]),
  ], [], '2026-12');
  assert.equal(m.mlOver, 5); assert.equal(m.mlOverValue, 50);
  assert.equal(m.coilsOver, 1); assert.equal(m.coilOverCharge, 500);
  assert.equal(m.totalCharge, 550);
  assert.equal(m.entries[0].chargeRate, 10);
  assert.equal(m.entries[1].chargeRate, 500);
});


test('default overuse Rs90/ml: Sabtain 12ml over = Rs1,080 to pay', () => {
  const profile: AllowanceProfile = {
    ...sabtain, overuseChargeMode: 'custom',
    customOverMlRate: 90, customOverCoilAmount: null,
  };
  const m = computeAllowanceMonth(profile, [
    creditSale('d', new Date('2026-12-12T12:00:00+05:00'), [refill(32, 20)]),
  ], [], '2026-12');
  assert.equal(m.mlOver, 12);
  assert.equal(m.mlOverValue, 1080);
  assert.equal(m.totalCharge, 1080);
});
