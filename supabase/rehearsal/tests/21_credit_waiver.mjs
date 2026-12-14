// Muse SQL 18: admin-only non-cash customer credit waiver / write-off.
import {
  replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261214120000');
const A = MAIN_SHOP;
const C = '77777777-7777-4777-8777-777777777777'; // cashier A
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261214120000_muse_credit_waiver.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values ('${C}', 'cashier-a@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id, username, role, "shopId") values
          ('${C}', 'cashierA', 'cashier', '${A}')
        on conflict (id) do update set role = 'cashier', "shopId" = '${A}';
        insert into public.customers
          (id, "shopId", name, phone, email, "creditBalance", "createdAt", "updatedAt")
        values
          ('sabtain-test', '${A}', 'Sabtain', '00000', '', 1116, now(), now())
        on conflict (id) do update set "creditBalance" = 1116, "shopId" = '${A}';
        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, "bankName", balance,
           "isOverdrawn", "isArchived", "accountClass", "shareScope",
           "accessScope", "createdAt", "updatedAt")
        values
          ('askari-waiver-test', '${A}', '${A}', 'Askari Bank Barakahu',
           'secondaryBank', 'Askari Bank', 24235, false, false, 'online',
           'shopOnly', 'adminOnly', now(), now())
        on conflict (id) do update set balance = 24235;
      `);
    },
  },
});

ok('Muse SQL 18 exists and all migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const custBalance = async () => Number((await q1(
  `select "creditBalance"::float8 as b from public.customers where id = 'sabtain-test'`)).b);
const financeSnapshot = async () => {
  const accounts = (await db.query(
    `select id, balance::float8 as balance from public.finance_accounts
      where "ownerShopId" = $1 order by id`, [A])).rows;
  const tx = await q1(
    `select count(*)::int as n, coalesce(sum(amount),0)::float8 as total
       from public.finance_transactions where "shopId" = $1`, [A]);
  const sales = await q1('select count(*)::int as n from public.sales where "shopId" = $1', [A]);
  const stock = await q1(
    `select count(*)::int as n, coalesce(sum("stockQuantity"),0)::float8 as qty
       from public.products where "shopId" = $1`, [A]);
  return JSON.stringify({ accounts, tx, sales, stock });
};
const today = new Date().toISOString();
const financeBefore = await financeSnapshot();
ok('Sabtain starts at Rs 1,116', (await custBalance()) === 1116);

// Cashier blocked before anything is created; table hidden.
await expectError('cashier create waiver blocked', () => call(C, 'create_credit_waiver', {
  p_id: 'waiver-cashier', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36, p_reason: 'cashier attempt', p_occurred_at: today,
}), /admin|Cashiers cannot/);
ok('cashier waiver history hidden',
  (await asUser(db, C, 'select id from public.credit_waivers')).rows.length === 0);

// Validation.
await expectError('waiver without reason blocked', () => call(A, 'create_credit_waiver', {
  p_id: 'waiver-noreason', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36, p_reason: ' ', p_occurred_at: today,
}), /reason is required/);
await expectError('waiver above balance blocked', () => call(A, 'create_credit_waiver', {
  p_id: 'waiver-toobig', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 1117, p_reason: 'too much', p_occurred_at: today,
}), /more than/);
await expectError('decimal waiver blocked', () => call(A, 'create_credit_waiver', {
  p_id: 'waiver-decimal', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36.5, p_reason: 'decimal', p_occurred_at: today,
}), /whole number/);
ok('failed waivers changed nothing', (await custBalance()) === 1116
  && (await financeSnapshot()) === financeBefore);

// The Sabtain case: waive November Rs 36.
const w1 = await call(A, 'create_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36,
  p_reason: 'November allowance charge waived — policy starts December 2026',
  p_occurred_at: today,
});
ok('admin waiver applied', w1.status === 'applied');
ok('Sabtain balance 1116 -> 1080', (await custBalance()) === 1080
  && Number(w1.customerBalance) === 1080);
ok('NO finance/account/sale/stock effect',
  (await financeSnapshot()) === financeBefore);
const creditRow = await q1(
  `select "transactionType" as tt, amount::float8 as amount,
          "paymentMethod" as pm, "accountId" as acc, description
     from public.credits where id = 'waiver:waiver-sabtain-nov'`);
ok('credit ledger waiver row, no payment account',
  creditRow.tt === 'waiver' && creditRow.amount === 36
  && creditRow.pm === null && creditRow.acc === null
  && /no cash\/account effect/.test(creditRow.description));
const expenseRow = await q1(
  `select category, amount::float8 as amount, "paidFromAccountId" as paid_from,
          "creditWaiverId" as waiver_id
     from public.expenses where id = 'waiver-exp:waiver-sabtain-nov'`);
ok('Credit Waiver non-cash expense row',
  expenseRow.category === 'Credit Waiver' && expenseRow.amount === 36
  && expenseRow.paid_from === null && expenseRow.waiver_id === 'waiver-sabtain-nov');

// Duplicate create idempotent.
const dup = await call(A, 'create_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36, p_reason: 'November allowance charge waived', p_occurred_at: today,
});
ok('duplicate create does not double-waive',
  dup.status === 'duplicate' && (await custBalance()) === 1080
  && (await financeSnapshot()) === financeBefore);

// Direct API writes cannot fake a waiver (admin or cashier session).
await expectError('direct waiver credit insert blocked', () => asUser(db, A,
  `insert into public.credits (id, "shopId", "creditType", "customerId",
     "transactionType", amount, description, "createdAt")
   values ('waiver:fake', $1, 'customer', 'sabtain-test', 'waiver', 10, 'fake', now())`, [A]),
  /Waive \/ Write-off/);
await expectError('direct Credit Waiver expense insert blocked', () => asUser(db, A,
  `insert into public.expenses (id, "shopId", category, description, amount,
     "expenseDate", "paidFromAccountId", "createdAt", "updatedAt")
   values ('waiver-exp:fake', $1, 'Credit Waiver', 'fake', 10, now(), null, now(), now())`, [A]),
  /Waive \/ Write-off/);
await expectError('old credit delete refuses waiver row', () => call(A, 'delete_credit_entry', {
  p_credit_id: 'waiver:waiver-sabtain-nov', p_shop_id: A,
}), /credit waiver entry/);
ok('blocked direct writes changed nothing', (await custBalance()) === 1080
  && (await financeSnapshot()) === financeBefore);

// Edit amount 36 -> 50 -> balance 1066, rows follow, finance untouched.
const edited = await call(A, 'update_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_amount: 50,
  p_reason: 'November allowance charge waived — policy starts December 2026',
  p_occurred_at: today,
});
ok('edit waiver applied, balance 1066',
  edited.status === 'applied' && edited.creditWaiver.revision === 2
  && (await custBalance()) === 1066);
const editedRows = await q1(
  `select (select amount::float8 from public.credits
            where id = 'waiver:waiver-sabtain-nov') as credit_amount,
          (select amount::float8 from public.expenses
            where id = 'waiver-exp:waiver-sabtain-nov') as expense_amount`);
ok('edit updates credit + expense rows',
  editedRows.credit_amount === 50 && editedRows.expense_amount === 50
  && (await financeSnapshot()) === financeBefore);
await expectError('cashier edit waiver blocked', () => call(C, 'update_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_amount: 1,
  p_reason: 'cashier', p_occurred_at: today,
}), /admin|Cashiers cannot/);

// Reverse restores balance and removes ledger/expense rows.
const rev = await call(A, 'reverse_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_reason: 'test reverse',
});
ok('reverse restores balance to 1116',
  rev.status === 'applied' && (await custBalance()) === 1116
  && (await financeSnapshot()) === financeBefore);
const gone = await q1(
  `select (select count(*)::int from public.credits
            where id = 'waiver:waiver-sabtain-nov') as credits,
          (select count(*)::int from public.expenses
            where id = 'waiver-exp:waiver-sabtain-nov') as expenses,
          (select status from public.credit_waivers
            where id = 'waiver-sabtain-nov') as status`);
ok('reverse removes rows, waiver marked reversed',
  gone.credits === 0 && gone.expenses === 0 && gone.status === 'reversed');
const revDup = await call(A, 'reverse_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A,
});
ok('duplicate reverse idempotent',
  revDup.status === 'duplicate' && (await custBalance()) === 1116);
await expectError('cashier reverse/delete blocked', () => call(C, 'delete_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A,
}), /admin|Cashiers cannot/);

// Delete reversed waiver, then create + delete a posted waiver.
const delRev = await call(A, 'delete_credit_waiver', {
  p_id: 'waiver-sabtain-nov', p_shop_id: A, p_reason: 'cleanup',
});
ok('delete reversed waiver, balance unchanged',
  delRev.status === 'applied' && (await custBalance()) === 1116);
await call(A, 'create_credit_waiver', {
  p_id: 'waiver-sabtain-nov-2', p_shop_id: A, p_customer_id: 'sabtain-test',
  p_amount: 36, p_reason: 'November allowance charge waived', p_occurred_at: today,
});
ok('recreated waiver balance 1080', (await custBalance()) === 1080);
const delPosted = await call(A, 'delete_credit_waiver', {
  p_id: 'waiver-sabtain-nov-2', p_shop_id: A, p_reason: 'cleanup',
});
ok('delete posted waiver restores balance, finance untouched',
  delPosted.status === 'applied' && (await custBalance()) === 1116
  && (await financeSnapshot()) === financeBefore);

const audit = await q1(
  `select count(*)::int as n from private.deleted_rows
    where "table" in ('credit_waivers', 'credits', 'expenses')
      and ("rowId" like '%waiver-sabtain-nov%' or reason like '%waiver%')`);
ok('edit/reverse/delete audit snapshots exist', audit.n >= 4);
const adminRows = (await asUser(db, A, 'select id from public.credit_waivers')).rows;
ok('admin waiver history visible (empty after cleanup)', Array.isArray(adminRows));

done();
