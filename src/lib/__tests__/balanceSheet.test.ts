import assert from 'node:assert/strict';
import test from 'node:test';
import {
  barakahuBalanceSheetTemplate, combineBalanceSheets, computeBalanceSheet, interShopPayableAdjustmentAmount,
} from '../balanceSheetCalc';
import { computePayables } from '../payablesCalc';

const barakahuInput = () => {
  const t = barakahuBalanceSheetTemplate('barakahu');
  return {
    shopId: 'barakahu', shopName: 'Moon Vapes Barakahu',
    financeAccounts: [
      { id: 'cash', name: 'Shop Cash', type: 'shopCash', accountClass: 'cash', ownerShopId: 'barakahu', balance: 4250 },
      { id: 'online', name: 'Primary Online', type: 'primaryOnline', accountClass: 'online', ownerShopId: 'barakahu', balance: 0 },
      { id: 'askari-b', name: 'Askari Bank Barakahu', type: 'secondaryBank', accountClass: 'online', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', ownerShopId: 'barakahu', balance: 24235 },
      { id: 'hostel-payable', name: 'Hostelcity Payable', type: 'secondaryBank', accountClass: 'currentLiability', counterpartyShopId: 'hostelcity', ownerShopId: 'barakahu', balance: -120035 },
    ],
    products: [{ id: 'inv', name: 'Inventory pool', category: 'device', stockQuantity: 1, costPrice: 336717 }],
    customers: [
      { id: 'sabtain', name: 'Sabtain', creditBalance: 1116 },
      { id: 'saim', name: 'Saim', creditBalance: 600 },
      { id: 'abdullah', name: 'Abdullah', creditBalance: 250 },
    ],
    openingEntries: t.entries, partners: t.partners,
    currentYearProfit: 0,
  } as any;
};

test('Barakahu preliminary: assets 597168, liabilities 840845, equity -243677', () => {
  const r = computeBalanceSheet(barakahuInput(), '2026-12-14');
  assert.equal(r.totalAssets, 597168);
  assert.equal(r.totalLiabilities, 840845);
  assert.equal(r.openingRetainedEarnings, -243677);
  assert.equal(r.totalEquity, -243677);
  assert.equal(r.difference, 0);
  assert.equal(r.totalAssets, r.totalLiabilities + r.totalEquity);
  // QBO/Xero classification: Zain AP + Hostelcity inter-shop current;
  // five loan providers long-term.
  assert.equal(r.currentLiabilities, 44810 + 123035);
  assert.equal(r.nonCurrentLiabilities, 28000 + 55000 + 200000 + 260000 + 130000);
  assert.deepEqual(r.partnerAllocations.map(p => [p.name, p.sharePercent, p.capital]),
    [['Talha', 40, 0], ['Maaz', 40, 0], ['Bahram', 20, 0]]);
  // Each long-term loan person is its own Balance Sheet line; section
  // total is the long-term subtotal.
  const longTerm = r.lines.filter(l => l.section === 'nonCurrentLiabilities');
  assert.deepEqual(longTerm.map(l => [l.code, l.label, l.amount]), [
    ['2110', 'Long-term Loans / Term Loans — Basit', 28000],
    ['2120', 'Long-term Loans / Term Loans — AbdurRafay', 55000],
    ['2140', 'Long-term Loans / Term Loans — Arslan', 200000],
    ['2150', 'Long-term Loans / Term Loans — Ahmer', 260000],
    ['2160', 'Long-term Loans / Term Loans — Fawad Bhai', 130000],
  ]);
  assert.equal(longTerm.reduce((sum, l) => sum + l.amount, 0), 673000);
});

test('payables list reconciles: vendor Zain, term loans, inter-shop', () => {
  const input = barakahuInput();
  const p = computePayables({
    financeAccounts: input.financeAccounts,
    openingEntries: input.openingEntries, today: '2026-12-14',
  });
  assert.equal(p.total, 840845);
  assert.equal(p.items.find(i => i.label.includes('Zain'))?.category,
    'Accounts Payable / Vendor Payable');
  assert.equal(p.items.filter(i => i.category === 'Long-term Loans / Term Loans')
    .reduce((s, i) => s + i.amount, 0), 673000);
  assert.equal(p.items.filter(i => i.interShop)
    .reduce((s, i) => s + i.amount, 0), 123035);
  for (const item of p.items) {
    assert.equal(item.entries[item.entries.length - 1].runningTotal, item.amount);
  }
});

test('combined eliminates inter-shop and Askari share counted once', () => {
  const barakahu = computeBalanceSheet(barakahuInput(), '2026-12-14');
  const hostelcity = computeBalanceSheet({
    shopId: 'hostelcity', shopName: 'Moon Vapes Hostel City',
    financeAccounts: [
      { id: 'hc-cash', name: 'Shop Cash', accountClass: 'cash', ownerShopId: 'hostelcity', balance: 1000 },
      { id: 'askari-h', name: 'Askari Bank Hostelcity', accountClass: 'online', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', ownerShopId: 'hostelcity', balance: 0 },
      { id: 'bara-rec', name: 'Barakahu Receivable', accountClass: 'otherCurrentAsset', counterpartyShopId: 'barakahu', ownerShopId: 'hostelcity', balance: 123035 },
    ],
    currentYearProfit: 0,
  } as any, '2026-12-14');
  const combined = combineBalanceSheets([barakahu, hostelcity], '2026-12-14');
  assert.equal(combined.lines.some(l => l.interShop), false);
  // Barakahu assets 597168 + Hostelcity cash 1000; receivable eliminated.
  assert.equal(combined.totalAssets, 598168);
  assert.equal(combined.totalLiabilities, 840845 - 123035);
  assert.equal(combined.difference, 0);
  assert.equal(combined.totalAssets, combined.totalLiabilities + combined.totalEquity);
});

test('COA mapping drives code/section; unmapped opening included once', () => {
  const input = barakahuInput();
  input.chartOfAccounts = [
    { id: 'coa-zain', code: '2040', name: 'Accounts Payable — Zain (Vendor)', statement: 'balanceSheet', section: 'currentLiabilities', accountClass: 'Accounts Payable', normalBalance: 'credit', openingBalance: 44810, isActive: true },
    { id: 'coa-prepaid', code: '1400', name: 'Prepaid Rent', statement: 'balanceSheet', section: 'currentAssets', accountClass: 'Other Current Asset', normalBalance: 'debit', openingBalance: 5000, isActive: true },
  ];
  input.coaMappings = [{
    id: 'm1', coaId: 'coa-zain', sourceType: 'openingEntry',
    sourceId: 'bs-opening:barakahu:loan-zain', cashFlowCategory: 'operating',
  }];
  const r = computeBalanceSheet(input, '2026-12-14');
  assert.equal(r.lines.find(l => l.label.includes('Zain'))?.code, '2040');
  // Mapped Zain opening not double-counted; unmapped prepaid +5000.
  assert.equal(r.totalAssets, 597168 + 5000);
  assert.equal(r.totalLiabilities, 840845);
});

test('liability payment reduces opening loan; charge increases it', () => {
  const input = barakahuInput();
  input.liabilityPayments = [{
    id: 'pay1', targetType: 'openingEntry',
    targetId: 'bs-opening:barakahu:loan-basit', amount: 8000,
    paymentDate: '2026-12-14', status: 'posted',
  }];
  input.liabilityCharges = [{
    id: 'charge1', sourceType: 'openingEntry',
    sourceId: 'bs-opening:barakahu:loan-basit', sourceLabel: 'Basit',
    relatedType: 'expense', relatedId: 'exp1', relatedLabel: 'Electricity',
    amount: 3000, chargeDate: '2026-12-14', status: 'posted',
  }];
  const r = computeBalanceSheet(input, '2026-12-14');
  assert.equal(r.totalLiabilities, 840845 - 8000 + 3000);
  assert.equal(r.cashFlow.financing, 3000);
  assert.equal(r.cashFlow.operating, -3000);
  const p = computePayables({
    financeAccounts: input.financeAccounts, openingEntries: input.openingEntries,
    liabilityPayments: input.liabilityPayments,
    liabilityCharges: input.liabilityCharges, today: '2026-12-14',
  });
  assert.equal(p.total, 840845 - 8000 + 3000);
});

test('vendor bill + customer advance + fund loan in payables, no double count', () => {
  const p = computePayables({
    bills: [{ id: 'b1', vendorId: 'v1', vendorName: 'IESCO', kind: 'expense', category: 'Electricity', description: 'Dec bill', amount: 10000, amountPaid: 4000, billDate: '2026-12-01', dueDate: '2026-12-10', status: 'partly_paid' } as any],
    customers: [{ id: 'c1', name: 'Advance Customer', creditBalance: -2000 }],
    fundAdditions: [{ id: 'f1', amount: 50000, sourceType: 'loanReceived', sourceName: 'Lender', occurredAt: '2026-12-01', status: 'posted' } as any],
    today: '2026-12-14',
  });
  assert.equal(p.total, 6000 + 2000 + 50000);
  assert.equal(p.items.find(i => i.kind === 'vendorBill')?.overdue, true);
});

test('Hostelcity draft: AbdurRafay + Talha term loans, ledger totals verified', async () => {
  const {
    hostelcityBalanceSheetTemplate, hostelcityTalhaLedgerTotals,
  } = await import('../balanceSheetCalc');
  assert.deepEqual(hostelcityTalhaLedgerTotals(), {
    taken: 243780, given: 122658.64, balance: 121121.36,
  });
  const t = hostelcityBalanceSheetTemplate('hostelcity');
  assert.deepEqual(t.partners.map(p => [p.name, p.sharePercent]),
    [['Talha', 50], ['Basit', 25], ['Maaz', 25]]);
  assert.deepEqual(
    t.entries.filter(e => e.accountType === 'partnerCapital')
      .map(e => [e.counterpartyName, e.amount, e.accountCode]),
    [['Talha', 500000, '3010'], ['Basit', 300000, '3020'], ['Maaz', 0, '3030']],
  );
  assert.equal(t.entries.find(e => e.accountType === 'securityDeposit')?.amount, 30000);
  assert.equal(t.entries.find(e => e.accountType === 'fixedAsset')?.amount, 150000);
  const abdur = t.entries.find(e => e.counterpartyName === 'AbdurRafay')!;
  const talha = t.entries.find(e => e.id.endsWith(':hostelcity-talha-ledger'))!;
  assert.equal(abdur.amount, 14200);
  assert.equal(abdur.classification, 'termLoan');
  assert.equal(abdur.section, 'nonCurrentLiabilities');
  assert.equal(abdur.accountType, 'loanPayable');
  assert.match(abdur.note || '', /not vendor payable/);
  assert.equal(talha.amount, 121121.36);
  assert.equal(talha.classification, 'termLoan');
  assert.equal(talha.section, 'nonCurrentLiabilities');
  assert.equal(talha.accountType, 'loanPayable');
  assert.match(talha.note || '', /not partner capital\/current/);
  assert.equal(talha.ledgerEntries?.length, 14);
  assert.equal(talha.ledgerEntries?.[0].date, '2026-05-19');
  assert.equal(talha.ledgerEntries?.at(-1)?.date, '2026-12-01');
  assert.equal(talha.ledgerEntries?.at(-1)?.balance, 121121.36);
  for (const text of [
    '2026-06-23 · Paid to Irfan for stock · Taken 38,500',
    '2026-07-14 · Injection for stock · Taken 44,590',
    '2026-08-14 · Paid to AbdurRafay · Taken 27,690',
    '2026-10-03 · Paid for Subtain Phone · Taken 33,000',
    'Taken Rs 243,780; Given Rs 122,658.64; Balance Rs 121,121.36',
  ]) assert.ok((talha.note || '').includes(text), text);

  const r = computeBalanceSheet({
    shopId: 'hostelcity', shopName: 'Moon Vapes Hostel City',
    openingEntries: t.entries, partners: t.partners, currentYearProfit: 0,
  } as any, '2026-12-14');
  assert.equal(r.totalAssets, 30000 + 150000);
  assert.equal(r.currentLiabilities, 0);
  assert.equal(r.nonCurrentLiabilities, 14200 + 121121.36);
  assert.equal(r.openingRetainedEarnings, -755321.36);
  assert.equal(r.totalEquity, 44678.64);
  assert.equal(r.difference, 0);
  assert.deepEqual(r.partnerAllocations.map(p => [p.name, p.sharePercent, p.capital]),
    [['Talha', 50, 500000], ['Basit', 25, 300000], ['Maaz', 25, 0]]);
  const talhaLine = r.lines.find(l => l.code === '2180' && l.label.includes('Talha'))!;
  assert.equal(talhaLine.amount, 121121.36);
  assert.equal(talhaLine.entries.length, 14);
  assert.equal(talhaLine.entries.at(-1)?.runningTotal, 121121.36);

  const p = computePayables({ openingEntries: t.entries, today: '2026-12-14' });
  assert.equal(p.total, 14200 + 121121.36);
  assert.equal(p.items.filter(i =>
    i.category === 'Long-term Loans / Term Loans').length, 2);
  const talhaPayable = p.items.find(i => i.targetId.endsWith(':hostelcity-talha-ledger'))!;
  assert.equal(talhaPayable.entries.length, 14);
  assert.equal(talhaPayable.entries.at(-1)?.runningTotal, 121121.36);
});

test('Hostelcity draft classifications remain selectable before import', async () => {
  const { hostelcityBalanceSheetTemplate } = await import('../balanceSheetCalc');
  const t = hostelcityBalanceSheetTemplate('hostelcity', {
    abdurRafay: 'vendorPayable', talha: 'partnerCurrentAccount',
  });
  const abdur = t.entries.find(e => e.counterpartyName === 'AbdurRafay')!;
  const talha = t.entries.find(e => e.id.endsWith(':hostelcity-talha-ledger'))!;
  assert.deepEqual(
    [abdur.section, abdur.accountType, abdur.accountCode],
    ['currentLiabilities', 'vendorPayable', '2041'],
  );
  assert.deepEqual(
    [talha.section, talha.accountType, talha.accountCode],
    ['equity', 'partnerCurrentAccount', '3040'],
  );
  const p = computePayables({ openingEntries: t.entries, today: '2026-12-14' });
  assert.equal(p.total, 14200 + 121121.36);
  assert.equal(p.items.find(i => i.targetId.endsWith(':hostelcity-talha-ledger'))?.category,
    'Partner Current Account');
  const capital = hostelcityBalanceSheetTemplate('hostelcity', {
    talha: 'partnerCapital',
  }).entries.find(e => e.id.endsWith(':hostelcity-talha-ledger'))!;
  assert.deepEqual([capital.section, capital.accountType, capital.accountCode],
    ['equity', 'partnerCapital', '3010']);
});

test('Barakahu live Hostelcity Payable already 123035: adjustment skipped, no double count', () => {
  assert.equal(interShopPayableAdjustmentAmount(123035, 120035), 3000);
  assert.equal(interShopPayableAdjustmentAmount(123035, 123035), 0);
  const t = barakahuBalanceSheetTemplate('barakahu', 123035);
  assert.equal(t.entries.some(e => e.accountType === 'interShopPayableAdjustment'), false);
  const input = barakahuInput();
  input.financeAccounts = input.financeAccounts.map((a:any) =>
    a.id === 'hostel-payable' ? { ...a, balance: -123035 } : a);
  input.openingEntries = t.entries;
  const r = computeBalanceSheet(input, '2026-12-14');
  assert.equal(r.currentLiabilities, 167845);
  assert.equal(r.totalLiabilities, 840845);
  assert.equal(r.lines.some(l => l.code === '2010'), false);
  assert.equal(r.lines.filter(l => l.code === '2020').reduce((sum,l)=>sum+l.amount,0), 123035);
});

test('fixed opening retained earnings + prior/current earnings roll-forward', () => {
  const input = barakahuInput();
  input.openingEntries = [...input.openingEntries, {
    id: 'bs-opening:barakahu:opening-retained-earnings', shopId: 'barakahu',
    accountCode: '3100', accountName: 'Opening Retained Earnings',
    section: 'equity', accountType: 'retainedEarnings', amount: -250000,
    openingDate: '2026-12-14', status: 'posted',
  }];
  input.priorRetainedEarnings = 2000;
  input.currentMonthProfit = 4323;
  const r = computeBalanceSheet(input, '2026-12-31');
  assert.equal(r.openingRetainedEarnings, -250000);
  assert.equal(r.openingRetainedEarningsFixed, true);
  assert.equal(r.priorRetainedEarnings, 2000);
  assert.equal(r.currentMonthEarnings, 4323);
  assert.equal(r.balancingAdjustment, 0);
  assert.equal(r.totalEquity, -243677);
  assert.equal(r.difference, 0);
  assert.ok(r.lines.find(l => l.code === '3110'));
  assert.ok(r.lines.find(l => l.code === '3200')?.label.includes('Current Month'));
});
