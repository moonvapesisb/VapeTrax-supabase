// Muse SQL 15: Add Funds (admin-only owner capital/other income/loan/advance).
import {
  replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212150000');
const A = MAIN_SHOP;
const C = '66666666-6666-4666-8666-666666666666'; // cashier A
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212150000_muse_add_funds.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values ('${C}', 'cashier-a@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id, username, role, "shopId") values
          ('${C}', 'cashierA', 'cashier', '${A}')
        on conflict (id) do update set role = 'cashier', "shopId" = '${A}';
        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, "bankName", balance,
           "isOverdrawn", "isArchived", "accountClass", "shareScope",
           "createdAt", "updatedAt")
        values
          ('askari-a', '${A}', '${A}', 'Askari Bank Barakahu', 'secondaryBank',
           'Askari Bank', 200, false, false, 'online', 'shopOnly', now(), now())
        on conflict (id) do nothing;
      `);
    },
  },
});

ok('Muse SQL 15 exists and all migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const balance = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);
const cashA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [A])).id;
const onlineA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [A])).id;
const cash0 = await balance(cashA);
const today = new Date().toISOString();

// Admin adds owner capital to Shop Cash; balance + ledger increase.
const f1 = await call(A, 'create_fund_addition', {
  p_id: 'fund-1', p_shop_id: A, p_account_id: cashA, p_amount: 50000,
  p_source_type: 'ownerCapital', p_source_name: 'Talha',
  p_reference: 'REF1', p_note: 'shop fund', p_occurred_at: today,
});
ok('admin Add Funds owner capital applied', f1.status === 'applied');
ok('Shop Cash balance increased by 50000', (await balance(cashA)) === cash0 + 50000);
const tx1 = await q1(
  `select type, direction, category, "referenceType" as rt from public.finance_transactions
    where "referenceId" = 'fund-1' and direction = 'in'`);
ok('ledger adjustment/in fundAddition Owner Capital',
  tx1.type === 'adjustment' && tx1.rt === 'fundAddition' && tx1.category === 'Owner Capital');

// Duplicate id idempotent.
const dup = await call(A, 'create_fund_addition', {
  p_id: 'fund-1', p_shop_id: A, p_account_id: cashA, p_amount: 50000,
  p_source_type: 'ownerCapital', p_source_name: 'Talha', p_occurred_at: today,
});
ok('duplicate create does not double-post',
  dup.status === 'duplicate' && (await balance(cashA)) === cash0 + 50000);

// Cashier blocked everywhere; history hidden.
await expectError('cashier Add Funds blocked', () => call(C, 'create_fund_addition', {
  p_id: 'fund-c', p_shop_id: A, p_account_id: cashA, p_amount: 100,
  p_source_type: 'ownerCapital',
}), /admin|Cashiers cannot/);
const cashierRows = (await asUser(db, C, 'select id from public.fund_additions')).rows;
ok('cashier history hidden', cashierRows.length === 0);
const adminRows = (await asUser(db, A, 'select id from public.fund_additions')).rows;
ok('admin history visible', adminRows.some(r => r.id === 'fund-1'));

// Validation + Askari admin-only account allowed for admin.
await expectError('loan without source name blocked', () => call(A, 'create_fund_addition', {
  p_id: 'fund-loan-bad', p_shop_id: A, p_account_id: onlineA, p_amount: 1000,
  p_source_type: 'loanReceived',
}), /Source name/);
await expectError('other without note blocked', () => call(A, 'create_fund_addition', {
  p_id: 'fund-other-bad', p_shop_id: A, p_account_id: onlineA, p_amount: 1000,
  p_source_type: 'other',
}), /note/);
const askari0 = await balance('askari-a');
const f2 = await call(A, 'create_fund_addition', {
  p_id: 'fund-2', p_shop_id: A, p_account_id: 'askari-a', p_amount: 5000,
  p_source_type: 'otherIncome', p_source_name: 'Misc', p_occurred_at: today,
});
ok('admin Add Funds to Askari owner-only account',
  f2.status === 'applied' && (await balance('askari-a')) === askari0 + 5000);

// Day-end breakdown fundsAdded separate from adjustments.
const preview = await call(A, 'get_cash_reconciliation_preview', {
  p_shop_id: A,
  p_business_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date()),
  p_account_id: cashA,
});
ok('breakdown fundsAdded line present',
  Number(preview.breakdown.fundsAdded) === 50000 && Number(preview.breakdown.adjustments) === 0);

// Edit amount/account/source: old leg reversed, new leg posted.
const online0 = await balance(onlineA);
const edited = await call(A, 'update_fund_addition', {
  p_id: 'fund-1', p_shop_id: A, p_account_id: onlineA, p_amount: 40000,
  p_source_type: 'loanReceived', p_source_name: 'Lender', p_occurred_at: today,
});
ok('edit fund addition applied', edited.status === 'applied' && edited.fundAddition.revision === 2);
ok('edit reverses cash and posts online',
  (await balance(cashA)) === cash0 && (await balance(onlineA)) === online0 + 40000);

// Reverse then delete.
const rev = await call(A, 'reverse_fund_addition', {
  p_id: 'fund-1', p_shop_id: A, p_reason: 'wrong entry',
});
ok('reverse fund addition restores balance',
  rev.status === 'applied' && (await balance(onlineA)) === online0);
const revDup = await call(A, 'reverse_fund_addition', { p_id: 'fund-1', p_shop_id: A });
ok('duplicate reverse idempotent', revDup.status === 'duplicate');
const del = await call(A, 'delete_fund_addition', {
  p_id: 'fund-2', p_shop_id: A, p_reason: 'cleanup',
});
ok('delete posted fund reverses Askari balance',
  del.status === 'applied' && (await balance('askari-a')) === askari0);
const audit = await q1(
  `select count(*)::int as n from private.deleted_rows where "table" = 'fund_additions'`);
ok('edit/delete audit snapshots exist', audit.n >= 2);

done();
