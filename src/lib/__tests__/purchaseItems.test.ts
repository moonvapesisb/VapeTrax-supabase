import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultBottleSizeMl, flavourMlAdded, purchaseLineSummary, toPurchaseItemPayload,
} from '../purchaseItems.ts';

const flavour = { category: 'e-liquid', bottleSize: '30' };
const coil = { category: 'coil' };

test('bottles x ml per bottle converts to ml added', () => {
  assert.equal(flavourMlAdded(
    { productId: 'p', units: 2, unitPrice: 1500, bottleSizeMl: 30, entryMode: 'bottles' },
    flavour), 60);
  assert.equal(flavourMlAdded(
    { productId: 'p', units: 1, unitPrice: 900, bottleSizeMl: 15, entryMode: 'bottles' },
    flavour), 15);
  assert.equal(flavourMlAdded(
    { productId: 'p', units: 3, unitPrice: 1000, bottleSizeMl: 20, entryMode: 'bottles' },
    flavour), 60);
});

test('direct ml entry adds units as ml', () => {
  assert.equal(flavourMlAdded(
    { productId: 'p', units: 20, unitPrice: 55, entryMode: 'ml' }, flavour), 20);
});

test('coils/devices have no ml conversion and no flavour fields in payload', () => {
  assert.equal(flavourMlAdded({ productId: 'c', units: 5, unitPrice: 600 }, coil), null);
  assert.deepEqual(
    toPurchaseItemPayload(
      { productId: 'c', units: 5, unitPrice: 600, bottleSizeMl: 30, entryMode: 'bottles' }, coil),
    { productId: 'c', units: 5, unitPrice: 600 });
});

test('summary shows bottles x size = ml and cost per ml', () => {
  assert.equal(purchaseLineSummary(
    { productId: 'p', units: 2, unitPrice: 1500, bottleSizeMl: 30, entryMode: 'bottles' },
    flavour), '2 bottle(s) × 30ml = 60ml added · Rs 50.00/ml');
});

test('default bottle size from product setup, fallback 30', () => {
  assert.equal(defaultBottleSizeMl({ bottleSize: '20ml' }), 20);
  assert.equal(defaultBottleSizeMl({ bottleSize: '' }), 30);
  assert.equal(defaultBottleSizeMl(null), 30);
});
