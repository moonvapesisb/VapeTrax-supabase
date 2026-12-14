import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSaleEditSummary,
  paymentLegsOf,
  saleItemReservedAmount,
  type SaleEditSideInput,
} from '../saleEditSummary';

const coil = (unitPrice: number, quantity = 1) => ({
  productId: 'coil-1', productName: 'Caliburn G3 Coil', category: 'coil',
  saleType: 'regular', quantity, unitPrice, totalPrice: unitPrice * quantity,
});
const device = (unitPrice: number, quantity = 1) => ({
  productId: 'device-1', productName: 'OXVA XLIM GO 2', category: 'device',
  saleType: 'regular', quantity, unitPrice, totalPrice: unitPrice * quantity,
});
const refill = (ml: number, unitPrice: number, quantity = 1) => ({
  productId: 'juice-1', productName: 'Tokyo Blue Pineapple', category: 'e-liquid',
  saleType: 'refill', refillAmount: ml, bottleSize: 30,
  quantity, unitPrice, totalPrice: unitPrice * quantity,
});

const side = (overrides: Partial<SaleEditSideInput>): SaleEditSideInput => ({
  totalAmount: 800,
  paymentMethod: 'cash',
  customerId: null,
  customerName: 'Walk-in',
  saleDate: '2026-12-13T10:00:00+05:00',
  cashAccountId: 'acc-cash',
  cashAccountName: 'Shop Cash',
  items: [coil(800)],
  ...overrides,
});

test('price change only: total, item line and no stock effect', () => {
  const summary = buildSaleEditSummary(side({}), side({ totalAmount: 720, items: [coil(720)] }));
  assert.equal(summary.oldTotal, 800);
  assert.equal(summary.newTotal, 720);
  assert.equal(summary.totalDifference, -80);
  assert.equal(summary.hasChanges, true);
  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].kind, 'changed');
  assert.equal(summary.items[0].oldUnitPrice, 800);
  assert.equal(summary.items[0].newUnitPrice, 720);
  assert.equal(summary.items[0].oldQuantity, summary.items[0].newQuantity);
  assert.deepEqual(summary.stockEffects.map(e => e.net), [0]);
  assert.equal(summary.payment.legsChanged, true); // cash leg follows the total
});

test('item added and item removed', () => {
  const summary = buildSaleEditSummary(
    side({ totalAmount: 800, items: [coil(800)] }),
    side({ totalAmount: 2900, items: [device(2900)] }),
  );
  const byKind = Object.fromEntries(summary.items.map(i => [i.kind, i]));
  assert.equal(byKind.removed.name, 'Caliburn G3 Coil');
  assert.equal(byKind.added.name, 'OXVA XLIM GO 2');
  assert.equal(summary.totalDifference, 2100);
  const stock = Object.fromEntries(summary.stockEffects.map(e => [e.productId, e]));
  assert.equal(stock['coil-1'].net, -1); // returned to stock
  assert.equal(stock['coil-1'].unit, 'pcs');
  assert.equal(stock['device-1'].net, 1); // taken from stock
});

test('quantity change is one changed line with a pcs stock effect', () => {
  const summary = buildSaleEditSummary(
    side({ totalAmount: 800, items: [coil(800, 1)] }),
    side({ totalAmount: 1600, items: [coil(800, 2)] }),
  );
  assert.equal(summary.items[0].kind, 'changed');
  assert.equal(summary.items[0].oldQuantity, 1);
  assert.equal(summary.items[0].newQuantity, 2);
  assert.equal(summary.stockEffects[0].net, 1);
});

test('refill ml change: ml on the line and ml stock effect', () => {
  const summary = buildSaleEditSummary(
    side({ totalAmount: 300, items: [refill(3, 300)] }),
    side({ totalAmount: 500, items: [refill(5, 500)] }),
  );
  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].kind, 'changed');
  assert.equal(summary.items[0].oldMl, 3);
  assert.equal(summary.items[0].newMl, 5);
  assert.equal(summary.stockEffects[0].unit, 'ml');
  assert.equal(summary.stockEffects[0].oldAmount, 3);
  assert.equal(summary.stockEffects[0].newAmount, 5);
  assert.equal(summary.stockEffects[0].net, 2);
});

test('cash to credit: legs, customer and credit difference', () => {
  const summary = buildSaleEditSummary(
    side({}),
    side({
      paymentMethod: 'credit', customerId: 'cust-1', customerName: 'Abdullah',
      cashAccountId: null, cashAccountName: null,
    }),
  );
  assert.equal(summary.payment.methodChanged, true);
  assert.deepEqual(summary.payment.oldLegs, { cash: 800, online: 0, credit: 0 });
  assert.deepEqual(summary.payment.newLegs, { cash: 0, online: 0, credit: 800 });
  assert.equal(summary.payment.customerChanged, true);
  assert.equal(summary.payment.oldCustomerName, 'Walk-in');
  assert.equal(summary.payment.newCustomerName, 'Abdullah');
  assert.equal(summary.payment.creditDifference, 800);
  assert.equal(summary.hasChanges, true);
});

test('split change keeps the total but moves the legs', () => {
  const summary = buildSaleEditSummary(
    side({
      totalAmount: 1000, paymentMethod: 'split',
      splitAmounts: { cash: 600, online: 400, credit: 0 },
      items: [coil(1000)],
      onlineAccountId: 'acc-online', onlineAccountName: 'Primary Online',
    }),
    side({
      totalAmount: 1000, paymentMethod: 'split',
      splitAmounts: { cash: 250, online: 500, credit: 250 },
      items: [coil(1000)],
      customerId: 'cust-1', customerName: 'Abdullah',
      onlineAccountId: 'acc-askari', onlineAccountName: 'Askari Bank Hostelcity',
    }),
  );
  assert.equal(summary.totalDifference, 0);
  assert.equal(summary.payment.methodChanged, false);
  assert.equal(summary.payment.legsChanged, true);
  assert.deepEqual(summary.payment.newLegs, { cash: 250, online: 500, credit: 250 });
  assert.equal(summary.payment.creditDifference, 250);
  assert.equal(summary.payment.onlineAccountChanged, true);
  assert.equal(summary.payment.cashAccountChanged, false);
  assert.equal(summary.hasChanges, true);
});

test('date change uses the Karachi calendar date and flags a past day', () => {
  // 2026-12-12T20:30Z is already 13 Dec in Karachi.
  const summary = buildSaleEditSummary(
    side({ saleDate: '2026-12-12T20:30:00.000Z' }),
    side({ saleDate: '2026-12-11' }),
    { today: '2026-12-13' },
  );
  assert.equal(summary.date.oldDate, '2026-12-13');
  assert.equal(summary.date.newDate, '2026-12-11');
  assert.equal(summary.date.changed, true);
  assert.equal(summary.date.touchesPastDay, true);
  assert.equal(summary.hasChanges, true);
});

test('same Karachi date at a different time is not a date change', () => {
  const summary = buildSaleEditSummary(
    side({ saleDate: '2026-12-13T01:00:00+05:00' }),
    side({ saleDate: '2026-12-13' }),
    { today: '2026-12-13' },
  );
  assert.equal(summary.date.changed, false);
  assert.equal(summary.date.touchesPastDay, false);
});

test('no change at all', () => {
  const summary = buildSaleEditSummary(side({}), side({}), { today: '2026-12-13' });
  assert.equal(summary.hasChanges, false);
  assert.equal(summary.totalDifference, 0);
  assert.equal(summary.items[0].kind, 'unchanged');
  assert.deepEqual(summary.stockEffects.map(e => e.net), [0]);
  assert.equal(summary.payment.legsChanged, false);
  assert.equal(summary.date.changed, false);
});

test('unknown old account is shown as not recorded, not claimed as a change', () => {
  const summary = buildSaleEditSummary(
    side({ cashAccountId: null, cashAccountName: null }),
    side({}),
  );
  assert.equal(summary.payment.oldCashAccountName, null);
  assert.equal(summary.payment.cashAccountChanged, false);
  assert.equal(summary.hasChanges, false);
});

test('paymentLegsOf and saleItemReservedAmount cover each line type', () => {
  assert.deepEqual(paymentLegsOf({ paymentMethod: 'online', totalAmount: 500 }),
    { cash: 0, online: 500, credit: 0 });
  assert.deepEqual(paymentLegsOf({ paymentMethod: 'split', totalAmount: 500, splitAmounts: '{"cash":200,"online":300}' }),
    { cash: 200, online: 300, credit: 0 });
  assert.equal(saleItemReservedAmount(refill(2.5, 250, 2)), 5);
  assert.equal(saleItemReservedAmount({
    productId: 'juice-1', saleType: 'full_bottle', bottleSize: '30ml', quantity: 2,
  }), 60);
  assert.equal(saleItemReservedAmount(coil(800, 3)), 3);
});
