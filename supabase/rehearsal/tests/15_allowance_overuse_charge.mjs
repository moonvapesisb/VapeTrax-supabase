// Muse SQL 12: Employee Allowance overuse charge at sale price.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212120000');
const A = MAIN_SHOP;
const B = '55555555-5555-4555-8555-555555555555';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212120000_muse_allowance_overuse_charge.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values ('${B}', 'allow-b@example.invalid');
        insert into public.profiles (id, username, role, "shopId")
          values ('${B}', 'ownerB', 'admin', '${B}');
        insert into public.shop_links ("shopA", "shopB") values
          (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid));
        insert into public.customers (id, "shopId", name, phone, "creditBalance") values
          ('cust-sabtain-a', '${A}', 'Sabtain', '00000', 560),
          ('cust-sabtain-b', '${B}', 'Sabtain', '00000', 0),
          ('cust-saim-a', '${A}', 'Saim', '00001', 0);
        insert into public.products
          (id, "shopId", name, category, "stockQuantity", "sellingPrice",
           "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
        values
          ('flavour-a', '${A}', 'Flaunt Mango Lassi', 'e-liquid', 1000, 3000, 1595, 30, 20, 53),
          ('coil-a', '${A}', 'G3 Coil', 'coil', 20, 800, 616.67, null, null, null),
          ('flavour-b', '${B}', 'Oxbar Mint Bubblegum', 'e-liquid', 1000, 3000, 1595, 30, 30, 53);
        insert into public.employee_allowances
          (id, "shopId", "customerId", "employeeName", "employeeKey",
           "monthlyMlAllowance", "coilBenefitType", "coilMonthlyLimit",
           "coilPrice", "isActive", "overuseMode")
        values
          ('allow-sabtain-a', '${A}', 'cust-sabtain-a', 'Sabtain', 'sabtain', 20, 'free', 1, 0, true, 'warn_record'),
          ('allow-sabtain-b', '${B}', 'cust-sabtain-b', 'Sabtain', 'sabtain', 20, 'free', 1, 0, true, 'warn_record'),
          ('allow-saim-a', '${A}', 'cust-saim-a', 'Saim', 'saim', 10, 'none', 0, 0, true, 'block');
        -- Sabtain December as the OLD backend charged it: 27ml (over 7
        -- charged 140), +2ml (whole over 9 charged again = 180),
        -- +3ml (whole over 12 charged again = 240). Total wrong 560.
        insert into public.allowance_usage
          (id, "shopId", "allowanceId", "customerId", "usageDate", kind,
           quantity, "productId", "productName", "stockDeducted",
           "amountPayable", "expenseId", "allowanceExpenseAmount", note)
        values
          ('sab-dec9', '${A}', 'allow-sabtain-a', 'cust-sabtain-a', '2026-12-09', 'ml', 27, 'flavour-a', 'Flaunt Mango Lassi', true, 140, 'allowance-exp:sab-dec9', 1060, 'manual'),
          ('sab-dec10', '${A}', 'allow-sabtain-a', 'cust-sabtain-a', '2026-12-10', 'ml', 2, 'flavour-a', 'Flaunt Mango Lassi', true, 180, null, 0, 'manual'),
          ('sab-dec12', '${A}', 'allow-sabtain-a', 'cust-sabtain-a', '2026-12-12', 'ml', 3, 'flavour-a', 'Flaunt Mango Lassi', true, 240, null, 0, 'manual'),
          ('sab-coil', '${A}', 'allow-sabtain-a', 'cust-sabtain-a', '2026-12-09', 'coil', 1, 'coil-a', 'G3 Coil', true, 0, 'allowance-exp:sab-coil', 616.67, 'manual');
        insert into public.credits
          (id, "shopId", "customerId", "transactionType", amount, description)
        values
          ('allowance:sab-dec9', '${A}', 'cust-sabtain-a', 'given', 140, 'old'),
          ('allowance:sab-dec10', '${A}', 'cust-sabtain-a', 'given', 180, 'old'),
          ('allowance:sab-dec12', '${A}', 'cust-sabtain-a', 'given', 240, 'old');
        insert into public.expenses
          (id, "shopId", category, description, amount, "expenseDate",
           "paidFromAccountId", "allowanceUsageId")
        values
          ('allowance-exp:sab-dec9', '${A}', 'Employee Allowance', 'old', 1060, '2026-12-09', null, 'sab-dec9'),
          ('allowance-exp:sab-coil', '${A}', 'Employee Allowance', 'old', 616.67, '2026-12-09', null, 'sab-coil');
      `);
    },
  },
});

// SQL 14 default is custom Rs90/ml; this SQL 12 rehearsal explicitly
// selects sale price to verify sale-price charging remains available.
await db.exec(`
  update public.employee_allowances
     set "overuseChargeMode" = 'sale_price', "customOverMlRate" = 90,
         "customOverCoilAmount" = null;
  select private.allowance_recalculate_month(
    '${A}', 'sabtain', '2026-12', null, null, null);
`);
ok('Muse SQL 12 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const usage = async id => q1(
  `select "withinQuantity"::float8 as within_q, "overQuantity"::float8 as over_q,
          "chargeRate"::float8 as rate, "benefitCharge"::float8 as benefit,
          "overCharge"::float8 as over_charge, "amountPayable"::float8 as amount,
          "allowanceExpenseAmount"::float8 as expense
     from public.allowance_usage where id = $1`, [id]);

// Existing Sabtain December corrected flavour-wise at sale price.
// Muse SQL 27 lifts the seeded Rs20/ml refill rate to Rs100/ml
// (approved 3ml = Rs300), so sale-price overuse is Rs100/ml here.
const d9 = await usage('sab-dec9');
const d10 = await usage('sab-dec10');
const d12 = await usage('sab-dec12');
ok('Sabtain 27ml: within 20, over 7 x Rs100 sale price = 700',
  d9.within_q === 20 && d9.over_q === 7 && d9.rate === 100 && d9.over_charge === 700);
ok('Sabtain +2ml: over 2 x Rs100 = 200 (not whole overage again)',
  d10.within_q === 0 && d10.over_q === 2 && d10.amount === 200);
ok('Sabtain +3ml: over 3 x Rs100 = 300; December 32/20 charge Rs1200',
  d12.amount === 300 && d9.amount + d10.amount + d12.amount === 1200);
const sabBalance = Number((await q1(
  `select "creditBalance"::float8 as b from public.customers where id = 'cust-sabtain-a'`)).b);
ok('customer balance corrected 560 -> 1200, rerun idempotent', sabBalance === 1200);
ok('allowance expense stays cost-only (20ml x 53 = 1060)',
  d9.expense === 1060);

// Code verify returns overuse mode; combined returns breakdown + balance.
await call(A, 'set_employee_code', {
  p_allowance_id: 'allow-sabtain-a', p_shop_id: A, p_code: '761211',
});
const verified = await call(A, 'verify_employee_code', { p_shop_id: A, p_code: '761211' });
ok('verify returns warn_record overuse mode', verified.overuseMode === 'warn_record');
const combined = await call(A, 'get_employee_allowance_combined', {
  p_shop_id: A, p_employee_key: 'sabtain', p_month: '2026-12',
});
const shopA = combined.shops.find(s => s.isThisShop);
ok('combined returns credit outstanding + stored breakdown',
  Number(shopA.creditBalance) === 1200
  && shopA.manualUsage.find(u => u.id === 'sab-dec12').overCharge === 300);

// January: crossing, then already-over incremental charge.
const jan1 = await call(A, 'upsert_allowance_usage', {
  p_id: 'jan-1', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-01-10', p_kind: 'ml', p_quantity: 18, p_product_id: 'flavour-a',
});
ok('18/20ml within, no charge', Number(jan1.amountPayable) === 0
  && Number(jan1.withinQuantity) === 18);
const jan2 = await call(A, 'upsert_allowance_usage', {
  p_id: 'jan-2', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-01-11', p_kind: 'ml', p_quantity: 5, p_product_id: 'flavour-a',
});
ok('crossing 5ml: within 2 + over 3 x Rs100 = 300, month charge 300',
  Number(jan2.withinQuantity) === 2 && Number(jan2.overQuantity) === 3
  && Number(jan2.chargeRate) === 100 && Number(jan2.amountPayable) === 300
  && Number(jan2.monthCharge) === 300);
const jan3 = await call(A, 'upsert_allowance_usage', {
  p_id: 'jan-3', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-01-12', p_kind: 'ml', p_quantity: 3, p_product_id: 'flavour-a',
});
ok('already over +3ml charges 300 only, month charge 600',
  Number(jan3.amountPayable) === 300 && Number(jan3.monthCharge) === 600);

// Backdated entry shifts later splits; delete recalculates back.
await call(A, 'upsert_allowance_usage', {
  p_id: 'jan-0', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-01-09', p_kind: 'ml', p_quantity: 2, p_product_id: 'flavour-a',
});
ok('backdated 2ml recalculates later entries chronologically',
  (await usage('jan-1')).over_q === 0
  && (await usage('jan-2')).over_q === 5
  && (await usage('jan-2')).amount === 500
  && (await usage('jan-3')).amount === 300);
await call(A, 'delete_allowance_usage', { p_usage_id: 'jan-0', p_shop_id: A });
const jan1AfterDelete = await usage('jan-1');
const jan2AfterDelete = await usage('jan-2');
ok('delete recalculates month back to crossing split',
  jan1AfterDelete.within_q === 18
  && jan2AfterDelete.within_q === 2
  && jan2AfterDelete.amount === 300,
  JSON.stringify({ jan1AfterDelete, jan2AfterDelete }));

// Edit earlier entry down: later over charge disappears.
await call(A, 'upsert_allowance_usage', {
  p_id: 'jan-1', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-01-10', p_kind: 'ml', p_quantity: 10, p_product_id: 'flavour-a',
});
ok('edit recalculates later entries (10+5+3=18 within, charges cleared)',
  (await usage('jan-2')).amount === 0 && (await usage('jan-3')).amount === 0);

// Coil: benefit free, over coil at selling price each time.
const coil1 = await call(A, 'upsert_allowance_usage', {
  p_id: 'feb-coil1', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-02-01', p_kind: 'coil', p_quantity: 2, p_product_id: 'coil-a',
});
ok('2 coils: 1 free benefit + 1 over x Rs800 selling price',
  Number(coil1.withinQuantity) === 1 && Number(coil1.overQuantity) === 1
  && Number(coil1.benefitCharge) === 0 && Number(coil1.overCharge) === 800);
const coil2 = await call(A, 'upsert_allowance_usage', {
  p_id: 'feb-coil2', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-02-02', p_kind: 'coil', p_quantity: 1, p_product_id: 'coil-a',
});
ok('another over coil charges Rs800 again (incremental)',
  Number(coil2.amountPayable) === 800 && Number(coil2.monthCharge) === 1600);

// Block profile cannot record overuse.
await call(A, 'upsert_allowance_usage', {
  p_id: 'saim-1', p_shop_id: A, p_allowance_id: 'allow-saim-a',
  p_usage_date: '2027-03-01', p_kind: 'ml', p_quantity: 10, p_product_id: 'flavour-a',
});
await expectError('block profile overuse refused', () =>
  call(A, 'upsert_allowance_usage', {
    p_id: 'saim-2', p_shop_id: A, p_allowance_id: 'allow-saim-a',
    p_usage_date: '2027-03-02', p_kind: 'ml', p_quantity: 1, p_product_id: 'flavour-a',
  }), /Allowance finished/);

// Linked shops combine; other shop flavour sale rate applies.
await call(A, 'upsert_allowance_usage', {
  p_id: 'mar-a', p_shop_id: A, p_allowance_id: 'allow-sabtain-a',
  p_usage_date: '2027-03-01', p_kind: 'ml', p_quantity: 15, p_product_id: 'flavour-a',
});
const marB = await call(B, 'upsert_allowance_usage', {
  p_id: 'mar-b', p_shop_id: B, p_allowance_id: 'allow-sabtain-b',
  p_usage_date: '2027-03-02', p_kind: 'ml', p_quantity: 10, p_product_id: 'flavour-b',
});
ok('linked shop: within 5 + over 5 x Rs30 flavour sale price = 150',
  Number(marB.withinQuantity) === 5 && Number(marB.overQuantity) === 5
  && Number(marB.chargeRate) === 30 && Number(marB.amountPayable) === 150);

done();
