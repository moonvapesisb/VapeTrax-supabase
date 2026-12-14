// Muse SQL 21: opening balance only in Chart of Accounts.
// COA create/edit atomically posts/updates one mapped non-cash opening
// entry; existing imported entries are reused; zero/reverse/delete sync.
import {
  replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261214150000');
const A = MAIN_SHOP;
const C = '77777777-7777-4777-8777-777777777777';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261214150000_muse_coa_opening_balance.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id,email) values ('${C}','cashier-coa@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id,username,role,"shopId")
        values ('${C}','cashierCoa','cashier','${A}')
        on conflict (id) do update set role='cashier',"shopId"='${A}';
      `);
    },
  },
});

ok('Muse SQL 21 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const cashId = (await q1(
  `select id from public.finance_accounts where "ownerShopId"=$1 and type='shopCash'`, [A])).id;
await db.exec(`update public.finance_accounts set balance=50000 where id='${cashId}'`);
const balance = async () => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id=$1', [cashId])).b);
const txCount = async () => Number((await q1(
  `select count(*)::int as n from public.finance_transactions where "shopId"=$1`, [A])).n);
const cashBefore = await balance();
const txBefore = await txCount();

const loanArgs = {
  p_id: 'coa-test-2190', p_shop_id: A, p_code: '2190',
  p_name: 'Loan Payable — New Lender', p_statement: 'balanceSheet',
  p_section: 'nonCurrentLiabilities', p_account_class: 'Long-term Loans',
  p_normal_balance: 'credit', p_opening_balance: 75000,
  p_cash_flow_category: 'financing',
  p_opening_date: '2026-12-14',
  p_opening_counterparty_name: 'New Lender',
  p_opening_note: 'Long-term loan opening balance from COA',
  p_opening_account_type: 'loanPayable',
};

// Cashier blocked; P&L opening balance blocked; date required.
await expectError('cashier COA opening blocked', () =>
  call(C, 'upsert_chart_account_with_opening', loanArgs), /admin|Cashiers/);
await expectError('P&L opening balance blocked', () =>
  call(A, 'upsert_chart_account_with_opening', {
    ...loanArgs, p_id: 'coa-test-pl', p_code: '6190', p_name: 'Rent',
    p_statement: 'profitLoss', p_section: 'operatingExpenses',
    p_account_class: 'Rent', p_normal_balance: 'debit',
  }), /Balance Sheet account/);
await expectError('opening date required', () =>
  call(A, 'upsert_chart_account_with_opening', {
    ...loanArgs, p_opening_date: null,
  }), /date is required/);

// Create long-term loan account + opening entry + mapping, no cash effect.
const created = await call(A, 'upsert_chart_account_with_opening', loanArgs);
ok('COA loan created with opening entry, financeEffect none',
  created.status === 'applied' && created.financeEffect === 'none'
  && created.openingEntry.amount === 75000
  && created.openingEntry.accountType === 'loanPayable'
  && created.openingEntry.section === 'nonCurrentLiabilities'
  && created.account.openingEntryId === created.openingEntry.id);
const mapped = await q1(`select "sourceType" as st, "sourceId" as sid
  from public.coa_mappings where "shopId"=$1 and "coaId"='coa-test-2190'`, [A]);
ok('opening entry mapped to COA as loan',
  mapped.st === 'loan' && mapped.sid === created.openingEntry.id);
ok('cash and finance transactions unchanged',
  await balance() === cashBefore && await txCount() === txBefore);

// Edit amount/date/counterparty/note updates same entry, no duplicate.
const edited = await call(A, 'upsert_chart_account_with_opening', {
  ...loanArgs, p_opening_balance: 70000, p_opening_date: '2026-12-01',
  p_opening_note: 'Corrected opening balance',
});
const entryCount = Number((await q1(
  `select count(*)::int as n from public.balance_sheet_opening_entries
    where "shopId"=$1 and "accountCode"='2190'`, [A])).n);
ok('edit updates same opening entry once',
  edited.openingEntry.id === created.openingEntry.id
  && edited.openingEntry.amount === 70000 && entryCount === 1);

// Existing imported entry mapped to COA is reused, not duplicated.
await call(A, 'apply_chart_of_accounts_seed', { p_shop_id: A, p_template: 'barakahu' });
await call(A, 'apply_balance_sheet_template', {
  p_shop_id: A,
  p_payload: {
    partners: [],
    entries: [{
      id: `bs-opening:${A}:loan-basit`, accountCode: '2110',
      accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      amount: 28000, openingDate: '2026-12-14', counterpartyName: 'Basit',
      note: 'Imported Barakahu draft',
    }],
  },
});
const basitCoa = await q1(
  `select id from public.chart_of_accounts where "shopId"=$1 and code='2110'`, [A]);
const basitEdited = await call(A, 'upsert_chart_account_with_opening', {
  p_id: basitCoa.id, p_shop_id: A, p_code: '2110',
  p_name: 'Loan Payable — Basit', p_statement: 'balanceSheet',
  p_section: 'nonCurrentLiabilities', p_account_class: 'Loan',
  p_normal_balance: 'credit', p_opening_balance: 27000,
  p_cash_flow_category: 'financing', p_opening_date: '2026-12-14',
  p_opening_counterparty_name: 'Basit',
  p_opening_note: 'Edited from COA ledger/account',
  p_opening_account_type: 'loanPayable',
});
const basitCount = Number((await q1(
  `select count(*)::int as n from public.balance_sheet_opening_entries
    where "shopId"=$1 and "accountCode"='2110'`, [A])).n);
ok('imported Basit entry reused and edited in place',
  basitEdited.openingEntry.id === `bs-opening:${A}:loan-basit`
  && basitEdited.openingEntry.amount === 27000 && basitCount === 1);

// Zero reverses linked entry and syncs COA opening display.
const zeroed = await call(A, 'upsert_chart_account_with_opening', {
  ...loanArgs, p_opening_balance: 0,
});
const zeroRow = await q1(`select c."openingBalance"::float8 as ob, e.status
  from public.chart_of_accounts c
  join public.balance_sheet_opening_entries e on e.id=c."openingEntryId"
 where c.id='coa-test-2190'`);
ok('zero opening reverses entry, COA opening zero',
  zeroed.openingEntry.status === 'reversed'
  && zeroRow.ob === 0 && zeroRow.status === 'reversed');

// Reverse/delete from COA ledger sync COA and mapping.
await call(A, 'reverse_balance_sheet_opening_entry', {
  p_id: `bs-opening:${A}:loan-basit`, p_shop_id: A, p_reason: 'test reverse',
});
const basitAfterReverse = await q1(
  `select "openingBalance"::float8 as ob from public.chart_of_accounts
    where "shopId"=$1 and code='2110'`, [A]);
ok('ledger reverse syncs COA opening to zero', basitAfterReverse.ob === 0);
await call(A, 'delete_balance_sheet_opening_entry', {
  p_id: `bs-opening:${A}:loan-basit`, p_shop_id: A, p_reason: 'test delete',
});
const afterDelete = await q1(`select
  (select count(*)::int from public.balance_sheet_opening_entries
    where id=$2) entries,
  (select count(*)::int from public.coa_mappings
    where "shopId"=$1 and "sourceId"=$2) mappings,
  (select "openingEntryId" from public.chart_of_accounts
    where "shopId"=$1 and code='2110') link`, [A, `bs-opening:${A}:loan-basit`]);
ok('ledger delete removes entry/mapping/link',
  afterDelete.entries === 0 && afterDelete.mappings === 0 && afterDelete.link === null);
ok('cash still unchanged after all opening work',
  await balance() === cashBefore && await txCount() === txBefore);
ok('cashier COA/opening tables hidden',
  (await asUser(db, C, 'select id from public.chart_of_accounts')).rows.length === 0
  && (await asUser(db, C, 'select id from public.balance_sheet_opening_entries')).rows.length === 0);

done();
