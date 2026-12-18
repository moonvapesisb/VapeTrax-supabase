// Muse SQL 30: flavour purchase bottle-size / direct-ml entry.
// A 30ml-setup flavour bought as 15/20ml bottles or direct ml must
// add the exact ml at the exact cost per ml; edit/delete must
// reverse the exact stored ml; SQL 29 category forcing stays.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261219023000');
const A = MAIN_SHOP;
const FLAV = 'prodFlavMl0000000001';
const COIL = 'prodCoilMl0000000002';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });
let cashId = null;

await migrate(db, {
  before: {
    '20261219023000_muse_flavour_ml_purchase.sql': async (d) => {
      const cash = (await d.query(
        `select id from public.finance_accounts
          where "ownerShopId"=$1 and type='shopCash'`, [A])).rows[0];
      cashId = cash.id;
      await d.exec(`
        insert into public.vendors (id,"shopId",name,"isActive")
        values ('vendor-ml','${A}','Flavour Vendor',true)
        on conflict (id) do nothing;
        update public.finance_accounts set balance=100000 where id='${cashId}';
        insert into public.products
          (id,"shopId",name,category,"costPrice","sellingPrice",
           "stockQuantity","bottleSize","pricePerMl","unitCostPerMl")
        values ('${FLAV}','${A}','Test Mango','e-liquid',0,3000,0,'30ml',100,0),
               ('${COIL}','${A}','Test Coil','coil',0,800,0,null,0,0)
        on conflict (id) do nothing;
        -- Legacy (pre-SQL-30) lines for the backfill.
        insert into public.bills
          (id,"shopId","vendorId",kind,category,description,amount,
           "amountPaid","billDate","dueDate",status)
        values ('bill-ml-legacy','${A}','vendor-ml','inventory',
                'Inventory Purchase','Legacy flavour bill',3000,0,
                '2026-12-10T00:00:00+05:00','2026-12-20','unpaid')
        on conflict (id) do nothing;
        insert into public.bill_items
          (id,"shopId","billId","productId","productName",units,"unitPrice","lineTotal")
        values ('item-ml-legacy','${A}','bill-ml-legacy','${FLAV}',
                'Test Mango',2,1500,3000)
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","createdAt","updatedAt")
        values ('exp-ml-legacy','${A}','Inventory Purchase','Legacy coils',300,
                '2026-12-10T05:00:00Z','${cashId}','vendor-ml',now(),now())
        on conflict (id) do nothing;
        insert into public.expense_items
          (id,"shopId","expenseId","productId","productName",units,"unitPrice","lineTotal")
        values ('item-coil-legacy','${A}','exp-ml-legacy','${COIL}',
                'Test Coil',3,100,300)
        on conflict (id) do nothing;
      `);
    },
  },
});
ok('Muse SQL 30 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) =>
  (await rpc(db, uid, fn, args)).rows[0].result;
const prod = async (id) => q1(
  `select "stockQuantity"::float8 stock, "unitCostPerMl"::float8 cpm,
          "costPrice"::float8 cost, "lastPurchasePrice"::float8 lpp
     from public.products where id=$1`, [id]);
const bottles = async (status, size) => Number((await q1(
  `select count(*)::int n from public.bottles
    where "productId"=$1 and status=$2 and "bottleSize"=$3`,
  [FLAV, status, size])).n);
const cashBal = async () => Number((await q1(
  'select balance::float8 b from public.finance_accounts where id=$1',
  [cashId])).b);
const billArgs = (id, items) => ({
  p_bill_id: id, p_shop_id: A, p_vendor_id: 'vendor-ml',
  p_kind: 'inventory', p_category: 'Miscellaneous',
  p_description: 'Flavour purchase', p_amount: null,
  p_bill_date: '2026-12-19T00:00:00+05:00', p_due_date: '2026-12-26',
  p_items: items, p_expense_date: '2026-12-19',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
const paidArgs = (id, items) => ({
  p_expense_id: id, p_tx_id: `tx-${id}`, p_shop_id: A,
  p_vendor_id: 'vendor-ml', p_category: 'Miscellaneous',
  p_description: 'Flavour purchase paid',
  p_expense_date: '2026-12-19T05:00:00Z', p_account_id: cashId,
  p_items: items, p_payment_date: '2026-12-19T05:00:00Z',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});

// Backfill: legacy flavour line = 2 default 30ml bottles = 60ml;
// legacy coil line = 3 units, no bottle size.
let item = await q1(
  `select "bottleSizeMl"::float8 size, "stockQuantityAdded"::float8 added,
          "entryMode" mode from public.bill_items where id='item-ml-legacy'`);
ok('legacy flavour line backfilled 30ml / 60ml added',
  item.size === 30 && item.added === 60 && item.mode === 'bottles');
item = await q1(
  `select "bottleSizeMl" size, "stockQuantityAdded"::float8 added
     from public.expense_items where id='item-coil-legacy'`);
ok('legacy coil line backfilled 3 units, no size',
  item.size === null && item.added === 3);

// 1. Default bottles: 2 x 30ml @ 1500 = 3000 -> +60ml, Rs 50/ml.
let r = await call(A, 'create_bill',
  billArgs('bill-ml-1', [{ productId: FLAV, units: 2, unitPrice: 1500 }]));
let p = await prod(FLAV);
ok('2x30ml bill applied, stock 60, cost/ml 50, costPrice 1500',
  r.status === 'applied' && p.stock === 60 && p.cpm === 50 && p.cost === 1500);
ok('SQL29 category still forced on flavour bill',
  (await q1(`select category c from public.bills where id='bill-ml-1'`)).c
    === 'Inventory Purchase');
ok('two closed 30ml bottles created', await bottles('closed', 30) === 2);
item = await q1(
  `select "bottleSizeMl"::float8 size, "stockQuantityAdded"::float8 added,
          "entryMode" mode from public.bill_items where "billId"='bill-ml-1'`);
ok('line stores 30ml / 60ml / bottles',
  item.size === 30 && item.added === 60 && item.mode === 'bottles');
ok('lastPurchasePrice 1500 per default bottle', p.lpp === 1500);

// 2. Smaller bottles: 1 x 15ml @ 900 -> +15ml, WAC (60*50+15*60)/75 = 52.
r = await call(A, 'create_bill', billArgs('bill-ml-2',
  [{ productId: FLAV, units: 1, unitPrice: 900, bottleSizeMl: 15 }]));
p = await prod(FLAV);
ok('1x15ml bill: stock 75, WAC/ml 52, costPrice 1560 (per 30ml)',
  r.status === 'applied' && p.stock === 75 && p.cpm === 52 && p.cost === 1560);
ok('one closed 15ml bottle created', await bottles('closed', 15) === 1);
ok('lastPurchasePrice normalised 900/15ml -> 1800 per 30ml', p.lpp === 1800);

// 3. Direct ml paid expense: 20ml, total 1100 -> unitPrice 55/ml.
const cashBefore = await cashBal();
r = await call(A, 'record_paid_inventory_expense', paidArgs('exp-ml-1',
  [{ productId: FLAV, units: 20, unitPrice: 55, entryMode: 'ml' }]));
p = await prod(FLAV);
ok('direct 20ml paid: stock 95, cash -1100, category forced',
  r.status === 'applied' && p.stock === 95
  && await cashBal() === cashBefore - 1100
  && (await q1(`select category c from public.expenses where id='exp-ml-1'`)).c
     === 'Inventory Purchase');
ok('one opened 20ml bottle created', await bottles('opened', 20) === 1);
item = await q1(
  `select "bottleSizeMl" size, "stockQuantityAdded"::float8 added,
          "entryMode" mode, "lineTotal"::float8 total
     from public.expense_items where "expenseId"='exp-ml-1'`);
ok('ml line stores ml mode / 20ml / total 1100',
  item.size === null && item.added === 20 && item.mode === 'ml'
  && item.total === 1100);
ok('lastPurchasePrice normalised 55/ml -> 1650 per 30ml', p.lpp === 1650);

// 4. Coil plain units unchanged.
r = await call(A, 'create_bill',
  billArgs('bill-coil-1', [{ productId: COIL, units: 5, unitPrice: 200 }]));
p = await prod(COIL);
item = await q1(
  `select "bottleSizeMl" size, "stockQuantityAdded"::float8 added
     from public.bill_items where "billId"='bill-coil-1'`);
ok('coil bill +5 units, cost 200, line stores 5 no size',
  r.status === 'applied' && p.stock === 5 && p.cost === 200
  && item.size === null && item.added === 5);

// 5. Rejections leave stock untouched.
await expectError('coil with bottleSizeMl rejected', () => call(A, 'create_bill',
  billArgs('bill-bad-1',
    [{ productId: COIL, units: 1, unitPrice: 200, bottleSizeMl: 15 }])),
  /not an e-liquid/);
await expectError('coil ml mode rejected', () => call(A, 'create_bill',
  billArgs('bill-bad-2',
    [{ productId: COIL, units: 10, unitPrice: 20, entryMode: 'ml' }])),
  /not an e-liquid/);
await expectError('bottleSizeMl 0 rejected', () => call(A, 'create_bill',
  billArgs('bill-bad-3',
    [{ productId: FLAV, units: 1, unitPrice: 900, bottleSizeMl: 0 }])),
  /at most 1000 ml/);
await expectError('bottleSizeMl 1001 rejected', () => call(A, 'create_bill',
  billArgs('bill-bad-4',
    [{ productId: FLAV, units: 1, unitPrice: 900, bottleSizeMl: 1001 }])),
  /at most 1000 ml/);
await expectError('ml mode with bottleSizeMl rejected',
  () => call(A, 'create_bill', billArgs('bill-bad-5',
    [{ productId: FLAV, units: 20, unitPrice: 55, entryMode: 'ml',
       bottleSizeMl: 20 }])),
  /not both/);
await expectError('fractional bottles rejected', () => call(A, 'create_bill',
  billArgs('bill-bad-6',
    [{ productId: FLAV, units: 1.5, unitPrice: 900, bottleSizeMl: 15 }])),
  /whole sealed bottles/);
p = await prod(FLAV);
ok('rejections changed no stock', p.stock === 95);

// 6. Edit bill-ml-2: 1x15ml @900 -> 1x20ml @1200. Stock 95-15+20=100,
//    WAC: reverse (95*52.6316-900)/80=51.25, apply (80*51.25+1200)/100=53.
r = await call(A, 'update_bill', {
  p_bill_id: 'bill-ml-2', p_shop_id: A, p_vendor_id: 'vendor-ml',
  p_category: 'Miscellaneous', p_description: 'Edited to 20ml',
  p_amount: null, p_bill_date: '2026-12-19T00:00:00+05:00',
  p_due_date: '2026-12-26',
  p_items: [{ productId: FLAV, units: 1, unitPrice: 1200, bottleSizeMl: 20 }],
  p_edit_id: 'edit-ml-2', p_expense_date: '2026-12-19',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
p = await prod(FLAV);
ok('edit 15ml->20ml: stock 100, WAC/ml 53, category forced',
  r.status === 'applied' && p.stock === 100 && p.cpm === 53
  && (await q1(`select category c from public.bills where id='bill-ml-2'`)).c
     === 'Inventory Purchase');
ok('closed 15ml gone, closed 20ml present',
  await bottles('closed', 15) === 0 && await bottles('closed', 20) === 1);

// 7. Delete direct-ml expense: exact 20ml and cash back.
r = await call(A, 'delete_expense',
  { p_expense_id: 'exp-ml-1', p_shop_id: A, p_rev_tx_id: 'rev-exp-ml-1' });
p = await prod(FLAV);
ok('ml expense delete: stock 80, opened bottle gone, cash restored',
  p.stock === 80 && await bottles('opened', 20) === 0
  && await cashBal() === cashBefore);

// 8. Delete blocked when a purchased bottle was opened.
await db.exec(`
  update public.bottles set status='opened', "remainingMl"=25
   where id = (select id from public.bottles
                where "productId"='${FLAV}' and status='closed'
                  and "bottleSize"=30 limit 1);
  update public.products set "stockQuantity"=75 where id='${FLAV}';`);
await expectError('delete blocked: sealed bottle opened',
  () => call(A, 'delete_bill', { p_bill_id: 'bill-ml-1', p_shop_id: A }),
  /sealed 30ml bottle/);
await db.exec(`
  update public.bottles set status='closed', "remainingMl"=30
   where "productId"='${FLAV}' and status='opened' and "bottleSize"=30;
  update public.products set "stockQuantity"=80 where id='${FLAV}';`);
r = await call(A, 'delete_bill', { p_bill_id: 'bill-ml-1', p_shop_id: A });
p = await prod(FLAV);
ok('delete 2x30ml bill: stock 20 (only 20ml bottle), WAC/ml 60',
  r.status === 'applied' && p.stock === 20 && p.cpm === 60
  && await bottles('closed', 30) === 0);

// 9. Paid expense bottles mode, edit, delete.
r = await call(A, 'record_paid_inventory_expense', paidArgs('exp-ml-2',
  [{ productId: FLAV, units: 1, unitPrice: 750, bottleSizeMl: 15 }]));
p = await prod(FLAV);
ok('paid 1x15ml: stock 35, cash -750',
  r.status === 'applied' && p.stock === 35
  && await cashBal() === cashBefore - 750);
r = await call(A, 'update_paid_inventory_expense', {
  p_expense_id: 'exp-ml-2', p_shop_id: A, p_vendor_id: 'vendor-ml',
  p_category: 'Miscellaneous', p_description: 'Edited paid flavour',
  p_expense_date: '2026-12-19T05:00:00Z', p_account_id: cashId,
  p_items: [{ productId: FLAV, units: 2, unitPrice: 750, bottleSizeMl: 15 }],
  p_edit_id: 'edit-exp-ml-2', p_payment_date: '2026-12-19T05:00:00Z',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
p = await prod(FLAV);
ok('paid edit to 2x15ml: stock 50, cash -1500, category forced',
  r.status === 'applied' && p.stock === 50
  && await cashBal() === cashBefore - 1500
  && (await q1(`select category c from public.expenses where id='exp-ml-2'`)).c
     === 'Inventory Purchase');
r = await call(A, 'delete_expense',
  { p_expense_id: 'exp-ml-2', p_shop_id: A, p_rev_tx_id: 'rev-exp-ml-2' });
p = await prod(FLAV);
ok('paid expense delete: stock 20, cash restored, 15ml bottles gone',
  p.stock === 20 && await cashBal() === cashBefore
  && await bottles('closed', 15) === 0);

// 10. Via-liability flavour purchase, then delete.
r = await call(A, 'record_inventory_expense_via_liability', {
  p_expense_id: 'exp-ml-liab', p_shop_id: A, p_vendor_id: 'vendor-ml',
  p_category: 'Miscellaneous', p_description: 'Flavour paid by lender',
  p_expense_date: '2026-12-19T05:00:00Z',
  p_items: [{ productId: FLAV, units: 1, unitPrice: 900, bottleSizeMl: 15 }],
  p_source_type: 'person', p_source_id: 'Lender', p_source_label: 'Lender',
  p_reference: null, p_note: null,
  p_payment_date: '2026-12-19T05:00:00Z',
  p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
});
p = await prod(FLAV);
ok('via-liability 1x15ml: stock 35, no cash, category forced',
  r.status === 'applied' && p.stock === 35
  && await cashBal() === cashBefore
  && (await q1(`select category c from public.expenses where id='exp-ml-liab'`)).c
     === 'Inventory Purchase');
r = await call(A, 'delete_expense',
  { p_expense_id: 'exp-ml-liab', p_shop_id: A, p_rev_tx_id: 'rev-exp-ml-liab' });
p = await prod(FLAV);
ok('via-liability delete: stock 20, charge reversed',
  p.stock === 20
  && (await q1(`select status s from public.liability_charges
                 where id='liabcharge:exp-ml-liab'`)).s === 'reversed');

// 11. Exact reversal after the product default size changes:
//     bill-ml-2 stored 20ml; default now 60ml must not remove 60.
await db.exec(
  `update public.products set "bottleSize"='60ml' where id='${FLAV}'`);
r = await call(A, 'delete_bill', { p_bill_id: 'bill-ml-2', p_shop_id: A });
p = await prod(FLAV);
ok('delete after default-size change removes exact stored 20ml',
  r.status === 'applied' && p.stock === 0
  && await bottles('closed', 20) === 0);

done();
