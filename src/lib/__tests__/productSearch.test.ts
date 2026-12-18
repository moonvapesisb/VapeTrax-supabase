import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterProducts, productMatchesSearch } from '../productSearch';

const products = [
  { id: '1', name: 'OXVA Mango Lassi 55MG 120ML', category: 'e-liquid', stockQuantity: 300 },
  { id: '2', name: 'Oxbar Mint Bubblegum 50mg', category: 'e-liquid', stockQuantity: 0 },
  { id: '3', name: 'Argus 0.4 Coil', category: 'coil', stockQuantity: 12 },
  { id: '4', name: 'Tokyo Pineapple Passionfruit 50mg', category: 'e-liquid', stockQuantity: 90 },
];

test('search matches name words in any order', () => {
  assert.deepEqual(filterProducts(products, 'mango oxva').map(p => p.id), ['1']);
  assert.deepEqual(filterProducts(products, 'pineapple').map(p => p.id), ['4']);
});

test('search matches category and partial words', () => {
  assert.deepEqual(filterProducts(products, 'coil').map(p => p.id), ['3']);
  assert.equal(productMatchesSearch(products[1], 'mint bubble'), true);
  assert.equal(productMatchesSearch(products[1], 'mango'), false);
});

test('empty search returns all, name-start matches rank first', () => {
  assert.equal(filterProducts(products, '').length, 4);
  assert.equal(filterProducts(products, 'ox')[0].id, '1');
});
