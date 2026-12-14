// Muse SQL 19: Balance Sheet + COA + payables + liability payments/charges.
import {
  replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261214130000');
const A = MAIN_SHOP;
const C = '88888888-8888-4888-8888-888888888888';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261214130000_muse_balance_sheet.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id,email) values ('${C}','cashier-bs@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id,username,role,"shopId")
        values ('${C}','cashierBS','cashier','${A}')
        on conflict (id) do update set role='cashier',"shopId"='${A}';
        insert into public.vendors (id,"shopId",name,"isActive")
        values ('vendor-bs','${A}','Zain Test Vendor',true)
        on conflict (id) do nothing;
        insert into public.bills
          (id,"shopId","vendorId",kind,category,description,amount,"amountPaid",
           "billDate","dueDate",status)
        values ('bill-bs','${A}','vendor-bs','expense','Electricity','Test bill',
                10000,0,now(),current_date,'unpaid')
        on conflict (id) do nothing;
      `);
    },
  },
});
ok('Muse SQL 19 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const cashId = (await q1(
  `select id from public.finance_accounts where "ownerShopId"=$1 and type='shopCash'`, [A])).id;
await db.exec(`update public.finance_accounts set balance=50000 where id='${cashId}'`);
const balance = async (id) => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id=$1', [id])).b);
const financeTxCount = async () => Number((await q1(
  `select count(*)::int as n from public.finance_transactions where "shopId"=$1`, [A])).n);

// Cashier blocked everywhere.
await expectError('cashier snapshot blocked', () =>
  call(C, 'get_balance_sheet_snapshot', { p_shop_id: A, p_as_of: '2026-12-14' }), /admin|Cashiers/);
await expectError('cashier COA seed blocked', () =>
  call(C, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'barakahu' }), /admin|Cashiers/);
await expectError('cashier pay liability blocked', () =>
  call(C, 'create_liability_payment', {
    p_id: 'pay-cashier', p_shop_id: A, p_target_type: 'person', p_target_id: 'x',
    p_paid_from_account_id: cashId, p_amount: 1,
  }), /admin|Cashiers/);
await expectError('cashier pay bill via liability blocked', () =>
  call(C, 'pay_bill_via_liability', {
    p_payment_id: 'billpay-cashier', p_shop_id: A, p_bill_id: 'bill-bs',
    p_amount: 100, p_source_type: 'person', p_source_id: 'Basit', p_source_label: 'Basit',
  }), /admin|Cashiers/);
ok('cashier COA/opening tables hidden',
  (await asUser(db, C, 'select id from public.chart_of_accounts')).rows.length === 0
  && (await asUser(db, C, 'select id from public.balance_sheet_opening_entries')).rows.length === 0);

// Template + COA seed idempotent, no finance effect.
const txBefore = await financeTxCount();
const cashBefore = await balance(cashId);
const payload = {
  partners: [
    { id: `bs-partner:${A}:talha`, name: 'Talha', sharePercent: 40 },
    { id: `bs-partner:${A}:maaz`, name: 'Maaz', sharePercent: 40 },
    { id: `bs-partner:${A}:bahram`, name: 'Bahram', sharePercent: 20 },
  ],
  entries: [
    { id: `bs-opening:${A}:loan-basit`, accountCode: '2110', accountName: 'Long-term Loans / Term Loans', section: 'nonCurrentLiabilities', accountType: 'loanPayable', amount: 28000, openingDate: '2026-12-14', counterpartyName: 'Basit' },
    { id: `bs-opening:${A}:loan-zain`, accountCode: '2040', accountName: 'Accounts Payable / Vendor Payable', section: 'currentLiabilities', accountType: 'vendorPayable', amount: 44810, openingDate: '2026-12-14', counterpartyName: 'Zain' },
  ],
};
await call(A, 'apply_balance_sheet_template', { p_shop_id: A, p_payload: payload });
await call(A, 'apply_balance_sheet_template', { p_shop_id: A, p_payload: payload });
await call(A, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'barakahu' });
await call(A, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'barakahu' });
const counts = await q1(`select
  (select count(*)::int from public.balance_sheet_partners where "shopId"=$1) partners,
  (select count(*)::int from public.balance_sheet_opening_entries where "shopId"=$1) entries,
  (select count(*)::int from public.chart_of_accounts where "shopId"=$1) coa,
  (select section from public.chart_of_accounts where "shopId"=$1 and code='2040') zain_section,
  (select section from public.chart_of_accounts where "shopId"=$1 and code='2110') basit_section`, [A]);
ok('template/COA idempotent; Zain current AP, Basit long-term',
  counts.partners === 3 && counts.entries === 2 && counts.coa >= 35
  && counts.zain_section === 'currentLiabilities'
  && counts.basit_section === 'nonCurrentLiabilities');
ok('opening setup/COA seed no finance effect',
  await balance(cashId) === cashBefore && await financeTxCount() === txBefore);

// Snapshot contains COA/mappings/payments/charges.
const snap = await call(A, 'get_balance_sheet_snapshot', { p_shop_id: A, p_as_of: '2026-12-14' });
const own = snap.shops.find(s => s.isOwnShop);
ok('snapshot own shop with COA + mappings',
  !!own && own.chartOfAccounts.length >= 35 && own.coaMappings.length >= 18
  && Array.isArray(own.liabilityPayments) && Array.isArray(own.liabilityCharges));

// Pay Liability partial + duplicate + edit/reverse/delete.
const pay = await call(A, 'create_liability_payment', {
  p_id: 'pay-basit-1', p_shop_id: A, p_target_type: 'openingEntry',
  p_target_id: `bs-opening:${A}:loan-basit`, p_paid_from_account_id: cashId,
  p_amount: 8000, p_payment_date: new Date().toISOString(), p_reference: 'test',
});
ok('pay liability partial applied, cash decreased',
  pay.status === 'applied' && await balance(cashId) === cashBefore - 8000
  && Number(pay.payment.outstandingAfter) === 20000);
const dupPay = await call(A, 'create_liability_payment', {
  p_id: 'pay-basit-1', p_shop_id: A, p_target_type: 'openingEntry',
  p_target_id: `bs-opening:${A}:loan-basit`, p_paid_from_account_id: cashId, p_amount: 8000,
});
ok('duplicate liability payment idempotent',
  dupPay.status === 'duplicate' && await balance(cashId) === cashBefore - 8000);
await expectError('overpay liability blocked', () => call(A, 'create_liability_payment', {
  p_id: 'pay-too-much', p_shop_id: A, p_target_type: 'openingEntry',
  p_target_id: `bs-opening:${A}:loan-basit`, p_paid_from_account_id: cashId, p_amount: 20001,
}), /more than/);
await call(A, 'update_liability_payment', {
  p_id: 'pay-basit-1', p_shop_id: A, p_paid_from_account_id: cashId,
  p_amount: 5000, p_payment_date: new Date().toISOString(),
});
ok('edit liability payment refunds difference', await balance(cashId) === cashBefore - 5000);
await call(A, 'reverse_liability_payment', { p_id: 'pay-basit-1', p_shop_id: A, p_reason: 'test' });
ok('reverse liability payment restores cash', await balance(cashId) === cashBefore);
await call(A, 'delete_liability_payment', { p_id: 'pay-basit-1', p_shop_id: A });

// Pay bill via liability: partial, no cash, vendor payment, charge.
const cashBeforeBill = await balance(cashId);
const billPay = await call(A, 'pay_bill_via_liability', {
  p_payment_id: 'billpay-liab-1', p_shop_id: A, p_bill_id: 'bill-bs', p_amount: 4000,
  p_source_type: 'openingEntry', p_source_id: `bs-opening:${A}:loan-basit`,
});
const bill = await q1(`select "amountPaid"::float8 paid,status from public.bills where id='bill-bs'`);
ok('bill partly paid via liability, no cash effect',
  billPay.status === 'applied' && bill.paid === 4000 && bill.status === 'partly_paid'
  && await balance(cashId) === cashBeforeBill);
const dupBillPay = await call(A, 'pay_bill_via_liability', {
  p_payment_id: 'billpay-liab-1', p_shop_id: A, p_bill_id: 'bill-bs', p_amount: 4000,
  p_source_type: 'openingEntry', p_source_id: `bs-opening:${A}:loan-basit`,
});
ok('duplicate bill-via-liability idempotent', dupBillPay.status === 'duplicate');
// Mixed cash payment for remainder via existing pay_bill.
await call(A, 'pay_bill', {
  p_payment_id: 'billpay-cash-1', p_tx_id: 'billpay-cash-tx-1', p_shop_id: A,
  p_bill_id: 'bill-bs', p_amount: 6000, p_account_id: cashId,
});
const bill2 = await q1(`select "amountPaid"::float8 paid,status from public.bills where id='bill-bs'`);
ok('mixed liability+cash bill payments complete bill',
  bill2.paid === 10000 && bill2.status === 'paid'
  && await balance(cashId) === cashBeforeBill - 6000);
// Reverse liability bill payment -> charge reversed, bill reopened.
await call(A, 'reverse_bill_payment', {
  p_payment_id: 'billpay-liab-1', p_shop_id: A, p_rev_tx_id: 'rev-billpay-liab-1',
});
const charge = await q1(`select status from public.liability_charges where id='liabcharge:billpay-liab-1'`);
const bill3 = await q1(`select "amountPaid"::float8 paid,status from public.bills where id='bill-bs'`);
ok('reverse bill-via-liability reverses charge and reopens bill',
  charge.status === 'reversed' && bill3.paid === 6000 && bill3.status === 'partly_paid');

// Simple expense via person liability + edit amount + delete.
const cashBeforeExp = await balance(cashId);
await call(A, 'create_expense_via_liability', {
  p_expense_id: 'exp-liab-1', p_shop_id: A, p_category: 'Electricity',
  p_description: 'Paid by Basit', p_amount: 3000,
  p_expense_date: new Date().toISOString(), p_vendor_id: 'vendor-bs',
  p_source_type: 'person', p_source_id: 'Basit', p_source_label: 'Basit',
});
const exp = await q1(`select amount::float8 amount,"paidFromAccountId" paid_from,
  "liabilitySourceLabel" label from public.expenses where id='exp-liab-1'`);
ok('expense via liability: paid, no cash, label set',
  exp.amount === 3000 && exp.paid_from === null && exp.label === 'Basit'
  && await balance(cashId) === cashBeforeExp);
await db.exec(`update public.expenses set amount=3500 where id='exp-liab-1'`);
const charge2 = await q1(`select amount::float8 amount,status from public.liability_charges where id='liabcharge:exp-liab-1'`);
ok('expense edit adjusts liability charge', charge2.amount === 3500 && charge2.status === 'posted');
await call(A, 'delete_expense', { p_expense_id: 'exp-liab-1', p_shop_id: A, p_rev_tx_id: 'rev-exp-liab-1' });
const charge3 = await q1(`select status from public.liability_charges where id='liabcharge:exp-liab-1'`);
ok('expense delete reverses liability charge, cash unchanged',
  charge3.status === 'reversed' && await balance(cashId) === cashBeforeExp);

// Inventory expense via liability: stock up, no cash.
const stockBefore = Number((await q1(
  `select "stockQuantity"::float8 q from public.products where id='prodPod0000000000001'`)).q);
await call(A, 'record_inventory_expense_via_liability', {
  p_expense_id: 'exp-inv-liab-1', p_shop_id: A, p_vendor_id: 'vendor-bs',
  p_category: 'Purchase', p_description: 'Devices paid by lender',
  p_expense_date: new Date().toISOString(),
  p_items: [{ productId: 'prodPod0000000000001', units: 2, unitPrice: 1000 }],
  p_source_type: 'person', p_source_id: 'Lender', p_source_label: 'Lender',
});
const stockAfter = Number((await q1(
  `select "stockQuantity"::float8 q from public.products where id='prodPod0000000000001'`)).q);
ok('inventory via liability: stock +2, cash unchanged',
  stockAfter === stockBefore + 2 && await balance(cashId) === cashBeforeExp);

// COA delete block reasons.
await expectError('system COA delete blocked', () => call(A, 'delete_chart_account', {
  p_id: `coa:${A}:1000`, p_shop_id: A,
}), /System COA/);
const audit = await q1(`select count(*)::int n from private.deleted_rows
  where "table" in ('liability_payments','liability_charges','chart_of_accounts')`);
ok('audit snapshots exist', audit.n >= 2);

// Hostelcity draft proposal: AbdurRafay + Talha term loans, ledger
// persisted, COA seed/mappings idempotent, no finance effect.
const cashBeforeHostelcityDraft = await balance(cashId);
const txBeforeHostelcityDraft = await financeTxCount();
const hostelcityPayload = {
  partners: [
    { id: `bs-partner:${A}:talha`, name: 'Talha', sharePercent: 50, note: 'Capital 500000' },
    { id: `bs-partner:${A}:basit`, name: 'Basit', sharePercent: 25, note: 'Capital 300000' },
    { id: `bs-partner:${A}:maaz`, name: 'Maaz', sharePercent: 25, note: 'Capital 0/no investment' },
  ],
  entries: [
    {
      id: `bs-opening:${A}:hostelcity-partner-capital-talha`,
      accountCode: '3010', accountName: 'Partner Capital — Talha',
      section: 'equity', accountType: 'partnerCapital', amount: 500000,
      openingDate: '2026-12-14', counterpartyName: 'Talha',
      partnerId: `bs-partner:${A}:talha`,
    },
    {
      id: `bs-opening:${A}:hostelcity-partner-capital-basit`,
      accountCode: '3020', accountName: 'Partner Capital — Basit',
      section: 'equity', accountType: 'partnerCapital', amount: 300000,
      openingDate: '2026-12-14', counterpartyName: 'Basit',
      partnerId: `bs-partner:${A}:basit`,
    },
    {
      id: `bs-opening:${A}:hostelcity-partner-capital-maaz`,
      accountCode: '3030', accountName: 'Partner Capital — Maaz',
      section: 'equity', accountType: 'partnerCapital', amount: 0,
      openingDate: '2026-12-14', counterpartyName: 'Maaz',
      partnerId: `bs-partner:${A}:maaz`,
    },
    {
      id: `bs-opening:${A}:hostelcity-security-deposit`,
      accountCode: '1300', accountName: 'Security Deposit',
      section: 'currentAssets', accountType: 'securityDeposit', amount: 30000,
      openingDate: '2026-12-14',
    },
    {
      id: `bs-opening:${A}:hostelcity-fixed-assets`,
      accountCode: '1400', accountName: 'Fixed Assets',
      section: 'fixedAssets', accountType: 'fixedAsset', amount: 150000,
      openingDate: '2026-12-14',
    },
    {
      id: `bs-opening:${A}:hostelcity-abdurrafay-payable`,
      accountCode: '2170', accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      amount: 14200, openingDate: '2026-12-14', counterpartyName: 'AbdurRafay',
      note: 'Term Loan / long-term loan (user confirmed; not vendor payable)',
      source: 'User confirmation 14 Dec 2026',
    },
    {
      id: `bs-opening:${A}:hostelcity-talha-ledger`,
      accountCode: '2180', accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      amount: 121121.36, openingDate: '2026-12-01', counterpartyName: 'Talha',
      note: 'Term Loan / long-term loan (user confirmed; not partner capital/current). Taken 243780; Given 122658.64; Balance 121121.36',
      source: 'Talha ledger supplied by user 14 Dec 2026',
      ledgerEntries: [
        { date: '2026-05-19', description: 'Paid to Saad for stock', taken: 50000 },
        { date: '2026-06-19', description: 'Paid to Saad for stock', taken: 50000 },
        { date: '2026-06-23', description: 'Paid to Irfan for stock', taken: 38500 },
        { date: '2026-07-07', description: 'Paid to Talha', given: 18260 },
        { date: '2026-07-14', description: 'Injection for stock', taken: 44590 },
        { date: '2026-08-14', description: 'Paid to Talha', given: 12284 },
        { date: '2026-08-14', description: 'Paid to AbdurRafay', taken: 27690 },
        { date: '2026-09-14', description: 'Paid to Talha', given: 14402.80 },
        { date: '2026-09-14', description: 'Paid to Talha', given: 10730.18 },
        { date: '2026-10-03', description: 'Paid for Subtain Phone', taken: 33000 },
        { date: '2026-10-31', description: 'Paid to Talha', given: 19842.66 },
        { date: '2026-11-09', description: 'Paid to Talha', given: 8570 },
        { date: '2026-11-18', description: 'Paid to Talha', given: 21369 },
        { date: '2026-12-01', description: 'Paid to Talha', given: 17200 },
      ],
    },
  ],
};
await call(A, 'apply_balance_sheet_template', { p_shop_id: A, p_payload: hostelcityPayload });
await call(A, 'apply_balance_sheet_template', { p_shop_id: A, p_payload: hostelcityPayload });
await call(A, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'hostelcity' });
await call(A, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'hostelcity' });
const hostelcityDraft = await q1(`select
  (select count(*)::int from public.balance_sheet_opening_entries
    where "shopId"=$1 and id like 'bs-opening:'||$1::text||':hostelcity-%') entries,
  (select amount::float8 from public.balance_sheet_opening_entries
    where id='bs-opening:'||$1::text||':hostelcity-abdurrafay-payable') abdur_amount,
  (select section from public.balance_sheet_opening_entries
    where id='bs-opening:'||$1::text||':hostelcity-abdurrafay-payable') abdur_section,
  (select amount::float8 from public.balance_sheet_opening_entries
    where id='bs-opening:'||$1::text||':hostelcity-talha-ledger') talha_amount,
  (select section from public.balance_sheet_opening_entries
    where id='bs-opening:'||$1::text||':hostelcity-talha-ledger') talha_section,
  (select jsonb_array_length("ledgerEntries") from public.balance_sheet_opening_entries
    where id='bs-opening:'||$1::text||':hostelcity-talha-ledger') ledger_count,
  (select count(*)::int from public.chart_of_accounts
    where "shopId"=$1 and code in ('2041','2170','2180','3010','3020','3030','3040')) coa_options,
  (select count(*)::int from public.coa_mappings
    where "shopId"=$1 and "sourceType"='openingEntry'
      and "sourceId" like 'bs-opening:'||$1::text||':hostelcity-%') mappings,
  (select coalesce(sum(amount),0)::float8 from public.balance_sheet_opening_entries
    where "shopId"=$1 and "accountType"='partnerCapital'
      and id like 'bs-opening:'||$1::text||':hostelcity-partner-capital-%') capital_total,
  (select count(*)::int from public.balance_sheet_partners
    where "shopId"=$1 and id in (
      'bs-partner:'||$1::text||':talha',
      'bs-partner:'||$1::text||':basit',
      'bs-partner:'||$1::text||':maaz')) hostelcity_partners`, [A]);
ok('Hostelcity draft term loans + Talha ledger persisted idempotently',
  hostelcityDraft.entries === 7
  && hostelcityDraft.hostelcity_partners === 3
  && hostelcityDraft.capital_total === 800000
  && hostelcityDraft.abdur_amount === 14200
  && hostelcityDraft.abdur_section === 'nonCurrentLiabilities'
  && hostelcityDraft.talha_amount === 121121.36
  && hostelcityDraft.talha_section === 'nonCurrentLiabilities'
  && hostelcityDraft.ledger_count === 14
  && hostelcityDraft.coa_options === 7
  && hostelcityDraft.mappings === 7);
ok('Hostelcity draft/COA seed no finance effect',
  await balance(cashId) === cashBeforeHostelcityDraft
  && await financeTxCount() === txBeforeHostelcityDraft);

done();
