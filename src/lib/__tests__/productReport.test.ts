import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeProductReport,
  groupProductEntriesByDay,
  normalizeProductMovements,
  productMovementRequestKey,
  withProductMovementTimeout,
} from '../productReport';
import { computeProfitLoss } from '../profitLoss';

const products = [
  {
    id: 'liquid-1', name: 'Tokyo Mango 30ml', category: 'e-liquid',
    stockQuantity: 45, costPrice: 1500, bottleSize: '30',
    minStockLevel: 60,
  },
  {
    id: 'coil-1', name: 'Caliburn G3 Coil', category: 'coil',
    stockQuantity: 8, costPrice: 562.5, minStockLevel: 2,
  },
  {
    id: 'device-1', name: 'XROS Device', category: 'device',
    stockQuantity: 3, costPrice: 2400,
  },
];

test('refill, full bottle, credit and split sales aggregate by product', () => {
  const result = computeProductReport([
    {
      id: 'sale-refill', paymentMethod: 'credit', totalAmount: 600, totalCOGS: 200,
      saleDate: '2026-12-01T10:00:00+05:00', customerName: 'Abdullah',
      items: [{
        productId: 'liquid-1', productName: 'Tokyo Mango 30ml', category: 'e-liquid',
        saleType: 'refill', refillAmount: 10, quantity: 2,
        unitPrice: 300, totalPrice: 600,
      }],
    },
    {
      id: 'sale-bottle', paymentMethod: 'split', totalAmount: 3000, totalCOGS: 1500,
      splitAmounts: { cash: 1000, online: 1000, credit: 1000 },
      saleDate: '2026-12-02T11:00:00+05:00',
      items: [{
        productId: 'liquid-1', productName: 'Tokyo Mango 30ml', category: 'e-liquid',
        saleType: 'full_bottle', bottleSize: 30, quantity: 1,
        unitPrice: 3000, totalPrice: 3000,
      }],
    },
  ], products);

  const row = result.rows.find(r => r.productId === 'liquid-1')!;
  assert.equal(row.soldQuantity, 50);
  assert.equal(row.refillMl, 20);
  assert.equal(row.fullBottles, 1);
  assert.equal(row.netRevenue, 3600);
  assert.equal(row.cogs, 1700);
  assert.equal(row.grossProfit, 1900);
  assert.equal(row.transactions, 2);
  assert.equal(row.entries[0].paymentLabel, 'Credit');
  assert.match(row.entries[1].paymentLabel, /^Split/);
  assert.equal(row.inventoryValue, 2250);
});

test('returns reduce quantity, revenue and COGS', () => {
  const result = computeProductReport([
    {
      id: 'sale-1', paymentMethod: 'cash', totalAmount: 1600, totalCOGS: 1125,
      saleDate: '2026-12-03T10:00:00+05:00',
      items: [{ productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 2, unitPrice: 800, totalPrice: 1600 }],
    },
    {
      id: 'return-1', paymentMethod: 'return', totalAmount: 800, totalCOGS: 562.5,
      saleDate: '2026-12-04T10:00:00+05:00',
      items: [{ productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 1, unitPrice: 800, totalPrice: 800 }],
    },
  ], products);

  const row = result.rows.find(r => r.productId === 'coil-1')!;
  assert.equal(row.soldQuantity, 2);
  assert.equal(row.returnQuantity, 1);
  assert.equal(row.netQuantity, 1);
  assert.equal(row.grossRevenue, 1600);
  assert.equal(row.returnValue, 800);
  assert.equal(row.netRevenue, 800);
  assert.equal(row.cogs, 562.5);
  assert.equal(row.grossProfit, 237.5);
  assert.equal(result.totals.returns, 800);
});

test('legacy Rs1 allowance is excluded from sold totals but kept visible', () => {
  const result = computeProductReport([
    {
      id: 'legacy-1', paymentMethod: 'credit', totalAmount: 1, totalCOGS: 100,
      saleDate: '2026-12-05T10:00:00+05:00', customerName: 'Sabtain',
      items: [{
        productId: 'liquid-1', productName: 'Tokyo Mango 30ml',
        saleType: 'refill', refillAmount: 2, quantity: 1,
        unitPrice: 1, totalPrice: 1,
      }],
    },
  ], products);

  const row = result.rows.find(r => r.productId === 'liquid-1')!;
  assert.equal(row.netQuantity, 0);
  assert.equal(row.netRevenue, 0);
  assert.equal(row.cogs, 0);
  assert.equal(row.legacyAllowanceQuantity, 2);
  assert.equal(row.legacyAllowanceLines, 1);
  assert.equal(result.legacyEntries.length, 1);
  assert.equal(result.totals.netRevenue, 0);
  assert.equal(result.totals.cogs, 0);
});

test('exact name match is flagged and unmatched lines are not dropped', () => {
  const result = computeProductReport([
    {
      id: 'sale-name', paymentMethod: 'cash', totalAmount: 3200, totalCOGS: 2400,
      saleDate: '2026-12-06T10:00:00+05:00',
      items: [
        { productName: '  xros   device ', quantity: 1, unitPrice: 3200, totalPrice: 3200 },
      ],
    },
    {
      id: 'sale-unknown', paymentMethod: 'online', totalAmount: 999, totalCOGS: 500,
      saleDate: '2026-12-06T12:00:00+05:00',
      items: [
        { productName: 'Deleted Mystery Product', quantity: 1, unitPrice: 999, totalPrice: 999 },
      ],
    },
    {
      id: 'sale-no-items', paymentMethod: 'cash', totalAmount: 250, totalCOGS: 100,
      saleDate: '2026-12-06T13:00:00+05:00', items: [],
    },
  ], products);

  const device = result.rows.find(r => r.productId === 'device-1')!;
  assert.equal(device.netRevenue, 3200);
  assert.equal(device.nameMatchedLines, 1);
  assert.equal(device.entries[0].matchedBy, 'name');
  assert.equal(result.unmatchedEntries.length, 2);
  assert.equal(result.totals.unmatchedNetRevenue, 1249);
  assert.equal(result.totals.unmatchedCogs, 600);
  assert.equal(result.totals.netRevenue, 4449);
  assert.equal(result.totals.cogs, 3000);
});

test('product plus unmatched totals reconcile to Profit & Loss', () => {
  const sales = [
    {
      id: 'discount-sale', paymentMethod: 'cash', totalAmount: 2700, totalCOGS: 2062.5,
      saleDate: '2026-12-07T10:00:00+05:00',
      items: [
        {
          productId: 'liquid-1', productName: 'Tokyo Mango 30ml', saleType: 'full_bottle',
          bottleSize: 30, quantity: 1, unitPrice: 3000, totalPrice: 3000,
          costPrice: 1500,
        },
        {
          productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 1,
          unitPrice: 800, totalPrice: 800, costPrice: 562.5,
        },
        {
          productName: 'Unknown Item', quantity: 1,
          unitPrice: 200, totalPrice: 200, costPrice: 100,
        },
      ],
    },
    {
      id: 'return-2', paymentMethod: 'return', totalAmount: -800, totalCOGS: 562.5,
      saleDate: '2026-12-08T10:00:00+05:00',
      items: [{
        productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 1,
        unitPrice: 800, totalPrice: 800,
      }],
    },
    {
      id: 'legacy-2', paymentMethod: 'credit', totalAmount: 1, totalCOGS: 50,
      saleDate: '2026-12-08T11:00:00+05:00',
      items: [{
        productId: 'liquid-1', productName: 'Tokyo Mango 30ml', saleType: 'refill',
        refillAmount: 1, quantity: 1, unitPrice: 1, totalPrice: 1,
      }],
    },
  ];
  const product = computeProductReport(sales, products);
  const pnl = computeProfitLoss(sales, [], [], new Set(), products);

  assert.equal(product.totals.grossRevenue, pnl.grossSales);
  assert.equal(product.totals.returns, pnl.returns);
  assert.equal(product.totals.netRevenue, pnl.netRevenue);
  assert.equal(product.totals.cogs, pnl.cogs);
  assert.equal(
    Math.round((product.totals.productNetRevenue + product.totals.unmatchedNetRevenue) * 100) / 100,
    pnl.netRevenue,
  );
  assert.equal(
    Math.round((product.totals.productCogs + product.totals.unmatchedCogs) * 100) / 100,
    pnl.cogs,
  );
});

test('daily grouping uses Pakistan calendar days and subtotals', () => {
  const result = computeProductReport([
    {
      id: 'late-sale', paymentMethod: 'cash', totalAmount: 800, totalCOGS: 562.5,
      // 2026-12-09 20:30 UTC is 2026-12-10 01:30 in Pakistan.
      saleDate: '2026-12-09T20:30:00.000Z',
      items: [{ productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 1, unitPrice: 800, totalPrice: 800 }],
    },
    {
      id: 'next-sale', paymentMethod: 'cash', totalAmount: 1600, totalCOGS: 1125,
      saleDate: '2026-12-10T12:00:00+05:00',
      items: [{ productId: 'coil-1', productName: 'Caliburn G3 Coil', quantity: 2, unitPrice: 800, totalPrice: 1600 }],
    },
  ], products);
  const row = result.rows.find(r => r.productId === 'coil-1')!;
  const days = groupProductEntriesByDay(row.entries);

  assert.equal(days.length, 1);
  assert.equal(days[0].dayKey, '2026-12-10');
  assert.equal(days[0].quantity, 3);
  assert.equal(days[0].revenue, 2400);
  assert.equal(days[0].cogs, 1687.5);
  assert.equal(days[0].profit, 712.5);
  assert.equal(days[0].transactions, 2);
});

test('stock movements classify purchase, transfer, allowance, sale and adjustment', () => {
  const movements = normalizeProductMovements([
    {
      id: 'm1', type: 'purchase', change: 60, previousStock: 0, newStock: 60,
      reason: 'Inventory purchase', actorName: 'Admin',
      createdAt: '2026-12-01T10:00:00+05:00', refId: 'bill-123456',
    },
    {
      id: 'm2', type: 'transfer_out', change: -30, previousStock: 60, newStock: 30,
      reason: 'Transfer to Moon Vapes Barakahu',
      createdAt: '2026-12-02T10:00:00+05:00',
    },
    {
      id: 'm3', type: 'allowance', mlChange: -2, previousStock: 30, newStockMl: 28,
      reason: 'Employee allowance',
      createdAt: '2026-12-03T10:00:00+05:00',
    },
    {
      id: 'm4', type: 'sale', mlChange: -10, previousStock: 28, newStockMl: 18,
      createdAt: '2026-12-04T10:00:00+05:00',
    },
    {
      id: 'm5', type: 'adjustment', change: 2, previousStock: 18, newStock: 20,
      reason: 'Stock count correction',
      createdAt: '2026-12-05T10:00:00+05:00',
    },
  ], products[0]);

  assert.deepEqual(
    movements.map(m => m.movementType),
    ['purchase', 'transfer_out', 'allowance', 'sale', 'adjustment'],
  );
  assert.equal(movements[2].quantityChange, -2);
  assert.equal(movements[2].newStock, 28);
  assert.equal(movements[0].reference, '#123456');
});


test('movement request key is a stable primitive, retry changes it', () => {
  const key = productMovementRequestKey('shop-1', 'coil-1', '2026-12-01', '2026-12-31', 0);
  assert.equal(
    key,
    productMovementRequestKey('shop-1', 'coil-1', '2026-12-01', '2026-12-31', 0),
  );
  assert.notEqual(
    key,
    productMovementRequestKey('shop-1', 'coil-1', '2026-12-01', '2026-12-31', 1),
  );
  assert.notEqual(
    key,
    productMovementRequestKey('shop-1', 'device-1', '2026-12-01', '2026-12-31', 0),
  );
});

test('movement timeout rejects a hung query instead of spinning forever', async () => {
  await assert.rejects(
    withProductMovementTimeout(new Promise(() => {}), 10),
    /timed out/,
  );
  assert.equal(await withProductMovementTimeout(Promise.resolve(42), 1000), 42);
});
