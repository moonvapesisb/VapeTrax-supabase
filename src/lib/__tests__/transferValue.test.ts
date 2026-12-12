import assert from 'node:assert/strict';
import test from 'node:test';
import {
  interShopAccountName,
  shopShortName,
  transferLineValue,
  transferTotals,
} from '../transferValue.ts';

test('line value uses quantity x last purchase price at 2 decimals', () => {
  assert.equal(transferLineValue(6, 566.67), 3400.02);
  assert.equal(transferLineValue(3, 1595), 4785);
  assert.equal(transferLineValue(2, 0), null);
  assert.equal(transferLineValue(2, null), null);
});

test('totals post whole rupees and expose rounding difference', () => {
  assert.deepEqual(transferTotals([
    { productName: 'Coil', quantity: 6, lastPurchasePrice: 566.67 },
    { productName: 'Flavour', quantity: 1, lastPurchasePrice: 1595 },
  ]), {
    totalValue: 4995.02,
    postedTotal: 4995,
    roundingDifference: -0.02,
    missingLastPurchasePrice: [],
  });
});

test('missing last purchase price names products for blocking', () => {
  const totals = transferTotals([
    { productName: 'Known', quantity: 1, lastPurchasePrice: 100 },
    { productName: 'Unknown Coil', quantity: 2, lastPurchasePrice: null },
  ]);
  assert.deepEqual(totals.missingLastPurchasePrice, ['Unknown Coil']);
  assert.equal(totals.totalValue, 100);
});

test('inter-shop account names normalize Moon Vapes shops', () => {
  assert.equal(shopShortName('Moon Vapes Hostel City'), 'Hostelcity');
  assert.equal(shopShortName('Moon Vapes Bhara Kahu'), 'Barakahu');
  assert.equal(interShopAccountName('Moon Vapes Barakahu', 'otherCurrentAsset'), 'Barakahu Receivable');
  assert.equal(interShopAccountName('Moon Vapes Hostel City', 'currentLiability'), 'Hostelcity Payable');
});
