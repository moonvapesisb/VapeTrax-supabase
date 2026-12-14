import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeReceivables } from '../receivablesCalc';

const base = {
  today: '2026-12-14',
  financeAccounts: [
    { id: 'inter', name: 'Barakahu Receivable', accountClass: 'otherCurrentAsset', counterpartyShopId: 'barakahu', balance: 123035, createdAt: '2026-12-01' },
    { id: 'other', name: 'Supplier Advance', accountClass: 'otherCurrentAsset', balance: 5000, createdAt: '2026-12-10' },
    { id: 'askari', name: 'Askari Bank Hostelcity', accountClass: 'online', balance: 0 },
    { id: 'cash', name: 'Shop Cash', accountClass: 'cash', balance: 31040 },
  ],
  financeTransactions: [
    { id: 't1', accountId: 'inter', direction: 'in', amount: 121600, occurredAt: '2026-12-01', description: 'Stock transfer' },
    { id: 't2', accountId: 'inter', direction: 'in', amount: 1435, occurredAt: '2026-12-05', description: 'Stock transfer' },
  ],
  customers: [
    { id: 'sabtain', name: 'Sabtain', creditBalance: 1080, createdAt: '2026-11-01' },
    { id: 'cust', name: 'Abdullah', creditBalance: 2834, createdAt: '2026-12-02' },
    { id: 'advance', name: 'Advance Customer', creditBalance: -500 },
  ],
  allowanceProfiles: [
    { id: 'p1', customerId: 'sabtain', employeeName: 'Sabtain', isActive: true },
  ],
  sales: [
    { id: 's1', customerId: 'cust', paymentMethod: 'credit', totalAmount: 3000, saleDate: '2026-12-02' },
    { id: 's2', customerId: 'sabtain', paymentMethod: 'split', totalAmount: 1000, splitAmounts: { cash: 400, online: 0, credit: 600 }, saleDate: '2026-12-09' },
  ],
  credits: [
    { id: 'c1', customerId: 'cust', transactionType: 'taken', amount: 166, createdAt: '2026-12-03', description: 'Payment' },
    { id: 'c2', customerId: 'sabtain', transactionType: 'given', amount: 516, createdAt: '2026-12-10', description: 'Overuse' },
    { id: 'c3', customerId: 'sabtain', transactionType: 'waiver', amount: 36, createdAt: '2026-12-14', description: 'November waived' },
  ],
  openingEntries: [
    { id: 'o1', section: 'currentAssets', accountType: 'securityDeposit', accountCode: '1300', accountName: 'Security Deposit', amount: 30000, openingDate: '2026-12-14', status: 'posted' },
    { id: 'o2', section: 'currentAssets', accountType: 'otherReceivable', accountCode: '1400', accountName: 'Other Receivable', counterpartyName: 'Person', amount: 2000, openingDate: '2026-12-01', status: 'posted' },
  ] as any[],
  fundAdditions: [
    { id: 'f1', amount: 3000, sourceType: 'receivableReceived', sourceName: 'Hostelcity loan Receivaed', accountName: 'Askari Bank Hostelcity', occurredAt: '2026-12-13', status: 'posted' },
  ] as any[],
};

test('receivables detail reconciles: inter-shop + customer + employee + other - collection', () => {
  const r = computeReceivables(base);
  // 123035 + 5000 + 1080 + 2834 + 2000 - 3000
  assert.equal(r.total, 130949);
  assert.equal(r.byKind.interShop, 123035);
  assert.equal(r.byKind.employee, 1080);
  assert.equal(r.byKind.customer, 2834);
  assert.equal(r.byKind.otherCurrentAsset, 5000);
  assert.equal(r.byKind.openingReceivable, 2000);
  assert.equal(r.byKind.collection, -3000);
  assert.equal(r.collections, 3000);
  assert.equal(r.items.reduce((s, i) => s + i.amount, 0), r.total);
});

test('employee classified once, advance customer excluded, security deposit excluded', () => {
  const r = computeReceivables(base);
  assert.equal(r.items.filter(i => i.targetId === 'sabtain').length, 1);
  assert.equal(r.items.find(i => i.targetId === 'sabtain')?.kind, 'employee');
  assert.equal(r.items.some(i => i.targetId === 'advance'), false);
  assert.equal(r.items.some(i => i.targetId === 'o1'), false);
  assert.equal(r.items.some(i => i.targetId === 'askari'), false);
});

test('ledgers reconcile to each item amount with age and received', () => {
  const r = computeReceivables(base);
  for (const item of r.items) {
    const last = item.entries[item.entries.length - 1];
    assert.equal(last?.runningTotal, item.amount, item.label);
  }
  const cust = r.items.find(i => i.targetId === 'cust')!;
  assert.equal(cust.originalAmount, 3000);
  assert.equal(cust.receivedAmount, 166);
  assert.equal(cust.ageDays, 12);
  const sabtain = r.items.find(i => i.targetId === 'sabtain')!;
  assert.equal(sabtain.receivedAmount, 36); // waiver received column, non-cash
  const inter = r.items.find(i => i.targetId === 'inter')!;
  assert.equal(inter.entries.length, 2);
});

test('Hostelcity live shape: 123035 + 3914 - 3000 = 123949', () => {
  const r = computeReceivables({
    today: '2026-12-14',
    financeAccounts: [
      { id: 'inter', name: 'Barakahu Receivable', accountClass: 'otherCurrentAsset', counterpartyShopId: 'barakahu', balance: 123035 },
    ],
    customers: [{ id: 'c', name: 'Customers', creditBalance: 3914 }],
    fundAdditions: [
      { id: 'f1', amount: 3000, sourceType: 'receivableReceived', sourceName: 'Hostelcity loan Receivaed', occurredAt: '2026-12-13', status: 'posted' },
    ] as any[],
  });
  assert.equal(r.total, 123949);
});
