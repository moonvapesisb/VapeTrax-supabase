// Muse SQL 29: inventory purchase posts to Inventory account only —
// the expense category above is never hit (user report 18 Dec 2026:
// Inventory Purchase bill with Category Miscellaneous double-counted).
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261218220000');
const A = MAIN_SHOP;
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
let cashId = null;
let cashBefore = null;

await migrate(db, {
  before: {
    '20261218220000_muse_inventory_only_posting.sql': async (d) => {
      const cash = (await d.query(
        `select id from public.finance_accounts
          where "ownerShopId"=$1 and type='shopCash'`, [A])).rows[0];
      cashId = cash.id;
      await d.exec(`
        insert into public.vendors (id,"shopId",name,"isActive")
        values ('vendor-committee','${A}','Committee',true)
        on conflict (id) do nothing;
        update public.finance_accounts set balance=100000 where id='${cashId}';
        -- Pre-SQL-29 inventory rows labelled with an operating category.
        insert into public.bills
          (id,"shopId","vendorId",kind,category,description,amount,
           "amountPaid","billDate","dueDate",status)
        values ('bill-inv-old','${A}','vendor-committee','inventory',
                'Miscellaneous','Old stock bill',5000,0,
                '2026-12-18T00:00:00+05:00','2026-12-25','unpaid')
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","createdAt","updatedAt")
        values ('exp-inv-old','${A}','Miscellaneous','Old stock paid',3000,
                '2026-12-18T05:00:00Z','${cashId}','vendor-committee',now(),now())
        on conflict (id) do nothing;
        insert into public.expense_items
          (id,"shopId","expenseId","productId","productName",units,"unitPrice","lineTotal")
        values ('item-inv-old','${A}','exp-inv-old','prodPod0000000000001',
                'Pod X',3,1000,3000)
        on conflict (id) do nothing;
        insert into public.finance_transactions
          (id,"shopId","ownerShopId","accountId",type,direction,amount,
           category,description,"referenceId","referenceType",
           "occurredAt","createdAt","updatedAt")
        values ('tx-inv-old','${A}','${A}','${cashId}','expense','out',3000,
                'Miscellaneous','Old stock paid','exp-inv-old','expense',
                '2026-12-18T05:00:00Z',now(),now())
        on conflict (id) do nothing;
        -- Simple expense + protected rows must stay untouched.
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","createdAt","updatedAt")
        values ('exp-tea','${A}','Miscellaneous','Tea',500,
                '2026-12-18T05:00:00Z','${cashId}',null,now(),now())
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","allowanceUsageId",
           "createdAt","updatedAt")
        values ('exp-allowance-29','${A}','Employee Allowance','Allowance',81,
                '2026-12-13T05:00:00Z',null,null,'usage-29',now(),now())
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","creditWaiverId",
           "createdAt","updatedAt")
        values ('exp-waiver-29','${A}','Credit Waiver','Waiver',36,
                '2026-12-14T05:00:00Z',null,null,'waiver-29',now(),now())
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","cashReconciliationId",
           "createdAt","updatedAt")
        values ('exp-recon-29','${A}','Cash Shortage','Shortage',50,
                '2026-12-13T05:00:00Z','${cashId}',null,'recon-29',now(),now())
        on conflict (id) do nothing;
      `);
      cashBefore = Number((await d.query(
        'select balance::float8 b from public.finance_accounts where id=$1',
        [cashId])).rows[0].b);
    },
  },
});
ok('Muse SQL 29 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) =>
  (await rpc(db, uid, fn, args)).rows[0].result;
const cashBal = async () => Number((await q1(
  'select balance::float8 b from public.finance_accounts where id=$1',
  [cashId])).b);
const stock = async () => Number((await q1(
  `select "stockQuantity"::float8 s from public.products
    where id='prodPod0000000000001'`)).s);
const cat = async (table, id) => (await q1(
  `select category c from public.${table} where id=$1`, [id])).c;

// Backfill: inventory relabelled, simple/protected untouched, cash same.
ok('backfill inventory bill category', await cat('bills', 'bill-inv-old') === 'Inventory Purchase');
ok('backfill inventory expense category', await cat('expenses', 'exp-inv-old') === 'Inventory Purchase');
ok('backfill inventory tx category', await cat('finance_transactions', 'tx-inv-old') === 'Inventory Purchase');
ok('simple expense category untouched', await cat('expenses', 'exp-tea') === 'Miscellaneous');
ok('allowance expense untouched', await cat('expenses', 'exp-allowance-29') === 'Employee Allowance');
ok('waiver expense untouched', await cat('expenses', 'exp-waiver-29') === 'Credit Waiver');
ok('reconciliation expense untouched', await cat('expenses', 'exp-recon-29') === 'Cash Shortage');
ok('backfill changed no cash', await cashBal() === cashBefore);

// Inventory bill with Miscellaneous sent by client: category forced,
// stock up, payable created, no cash movement.
const stockBefore = await stock();
let r = await call(A, 'create_bill', {
  p_bill_id: 'bill-inv-29', p_shop_id: A, p_vendor_id: 'vendor-committee',
  p_kind: 'inventory', p_category: 'Miscellaneous',
  p_description: 'Stock bill', p_amount: null,
  p_bill_date: '2026-12-18T00:00:00+05:00', p_due_date: '2026-12-25',
  p_items: [{ productId: 'prodPod0000000000001', units: 2, unitPrice: 1000 }],
  p_expense_date: '2026-12-18', p_service_period_start: '2026-12-01',
  p_service_period_end: '2026-12-31',
});
ok('inventory bill applied', r.status === 'applied');
ok('inventory bill category forced', await cat('bills', 'bill-inv-29') === 'Inventory Purchase');
ok('inventory bill stock +2', await stock() === stockBefore + 2);
ok('inventory bill no cash movement', await cashBal() === cashBefore);
let misc = Number((await q1(
  `select coalesce(sum(amount),0)::float8 s from public.bills
    where "shopId"=$1 and category='Miscellaneous' and kind='inventory'`,
  [A])).s);
ok('no inventory bill in Miscellaneous', misc === 0);

// Simple bill keeps its category.
r = await call(A, 'create_bill', {
  p_bill_id: 'bill-simple-29', p_shop_id: A, p_vendor_id: 'vendor-committee',
  p_kind: 'expense', p_category: 'Miscellaneous',
  p_description: 'Tea bill', p_amount: 700,
  p_bill_date: '2026-12-18T00:00:00+05:00', p_due_date: '2026-12-25',
  p_items: null, p_expense_date: '2026-12-18',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
ok('simple bill applied + category kept',
  r.status === 'applied' && await cat('bills', 'bill-simple-29') === 'Miscellaneous');

// Edit inventory bill sending Miscellaneous again: still forced.
r = await call(A, 'update_bill', {
  p_bill_id: 'bill-inv-29', p_shop_id: A, p_vendor_id: 'vendor-committee',
  p_category: 'Miscellaneous', p_description: 'Stock bill edited',
  p_amount: null, p_bill_date: '2026-12-18T00:00:00+05:00',
  p_due_date: '2026-12-25',
  p_items: [{ productId: 'prodPod0000000000001', units: 3, unitPrice: 1000 }],
  p_edit_id: 'edit-bill-29', p_expense_date: '2026-12-18',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
ok('inventory bill edit applied, category forced, stock adjusted',
  r.status === 'applied'
  && await cat('bills', 'bill-inv-29') === 'Inventory Purchase'
  && await stock() === stockBefore + 3);

// Paid inventory expense: Inventory + cash out, category forced on
// expense and finance transaction.
const cashPrePaid = await cashBal();
r = await call(A, 'record_paid_inventory_expense', {
  p_expense_id: 'exp-inv-29', p_tx_id: 'tx-inv-29', p_shop_id: A,
  p_vendor_id: 'vendor-committee', p_category: 'Miscellaneous',
  p_description: 'Stock paid', p_expense_date: '2026-12-18T05:00:00Z',
  p_account_id: cashId,
  p_items: [{ productId: 'prodPod0000000000001', units: 1, unitPrice: 1000 }],
  p_payment_date: '2026-12-18T05:00:00Z',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
ok('paid inventory expense applied', r.status === 'applied');
ok('paid inventory expense category forced',
  await cat('expenses', 'exp-inv-29') === 'Inventory Purchase');
ok('paid inventory tx category forced',
  await cat('finance_transactions', 'tx-inv-29') === 'Inventory Purchase');
ok('paid inventory cash out 1000 only', await cashBal() === cashPrePaid - 1000);

// Edit paid inventory expense: category stays forced.
r = await call(A, 'update_paid_inventory_expense', {
  p_expense_id: 'exp-inv-29', p_shop_id: A, p_vendor_id: 'vendor-committee',
  p_category: 'Miscellaneous', p_description: 'Stock paid edited',
  p_expense_date: '2026-12-18T05:00:00Z', p_account_id: cashId,
  p_items: [{ productId: 'prodPod0000000000001', units: 2, unitPrice: 1000 }],
  p_edit_id: 'edit-exp-29', p_payment_date: '2026-12-18T05:00:00Z',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
ok('paid inventory edit applied, category forced, cash adjusted',
  r.status === 'applied'
  && await cat('expenses', 'exp-inv-29') === 'Inventory Purchase'
  && await cashBal() === cashPrePaid - 2000);

// Delete paid inventory expense: stock + cash reversed, nothing left
// in Miscellaneous.
const stockPreDelete = await stock();
r = await call(A, 'delete_expense', {
  p_expense_id: 'exp-inv-29', p_shop_id: A, p_rev_tx_id: 'tx-inv-29-rev',
});
ok('inventory expense delete reverses stock and cash',
  await stock() === stockPreDelete - 2 && await cashBal() === cashPrePaid);
misc = Number((await q1(
  `select coalesce(sum(amount),0)::float8 s from public.expenses
    where "shopId"=$1 and category='Miscellaneous'
      and id in (select "expenseId" from public.expense_items)`,
  [A])).s);
ok('no inventory expense in Miscellaneous', misc === 0);

done();
