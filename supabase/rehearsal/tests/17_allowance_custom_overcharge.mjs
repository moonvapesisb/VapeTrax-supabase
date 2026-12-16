// Muse SQL 14: Employee Allowance custom overuse amount.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212140000');
const A = MAIN_SHOP;
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const currentMonth = today.slice(0, 7);

await migrate(db, {
  before: {
    '20261212140000_muse_allowance_custom_overcharge.sql': async (d) => {
      await d.exec(`
        insert into public.customers (id, "shopId", name, phone, "creditBalance") values
          ('cust-custom-sabtain', '${A}', 'Sabtain', '00000', 240),
          ('cust-custom-current', '${A}', 'Current Employee', '00002', 0);
        insert into public.products
          (id, "shopId", name, category, "stockQuantity", "sellingPrice",
           "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
        values
          ('flavour-custom', '${A}', 'Flaunt Mango Lassi', 'e-liquid', 1000, 3000, 1595, 30, 20, 53),
          ('coil-custom', '${A}', 'G3 Coil', 'coil', 20, 800, 616.67, null, null, null);
        insert into public.employee_allowances
          (id, "shopId", "customerId", "employeeName", "employeeKey",
           "monthlyMlAllowance", "coilBenefitType", "coilMonthlyLimit",
           "coilPrice", "isActive", "overuseMode")
        values
          ('allow-custom-sabtain', '${A}', 'cust-custom-sabtain', 'Sabtain',
           'sabtain', 20, 'free', 1, 0, true, 'warn_record'),
          ('allow-custom-current', '${A}', 'cust-custom-current', 'Current Employee',
           'current-employee', 20, 'free', 1, 0, true, 'warn_record');
        insert into public.allowance_usage
          (id, "shopId", "allowanceId", "customerId", "usageDate", kind,
           quantity, "productId", "productName", "stockDeducted",
           "amountPayable", "withinQuantity", "overQuantity", "chargeRate",
           "benefitCharge", "overCharge", "expenseId",
           "allowanceExpenseAmount", note)
        values
          ('custom-dec9', '${A}', 'allow-custom-sabtain', 'cust-custom-sabtain',
           '2026-12-09', 'ml', 27, 'flavour-custom', 'Flaunt Mango Lassi',
           true, 140, 20, 7, 20, 0, 140,
           'allowance-exp:custom-dec9', 1060, 'manual'),
          ('custom-dec10', '${A}', 'allow-custom-sabtain', 'cust-custom-sabtain',
           '2026-12-10', 'ml', 2, 'flavour-custom', 'Flaunt Mango Lassi',
           true, 40, 0, 2, 20, 0, 40, null, 0, 'manual'),
          ('custom-dec12', '${A}', 'allow-custom-sabtain', 'cust-custom-sabtain',
           '2026-12-12', 'ml', 3, 'flavour-custom', 'Flaunt Mango Lassi',
           true, 60, 0, 3, 20, 0, 60, null, 0, 'manual');
        insert into public.credits
          (id, "shopId", "customerId", "transactionType", amount, description)
        values
          ('allowance:custom-dec9', '${A}', 'cust-custom-sabtain', 'given', 140, 'old'),
          ('allowance:custom-dec10', '${A}', 'cust-custom-sabtain', 'given', 40, 'old'),
          ('allowance:custom-dec12', '${A}', 'cust-custom-sabtain', 'given', 60, 'old');
        insert into public.expenses
          (id, "shopId", category, description, amount, "expenseDate",
           "paidFromAccountId", "allowanceUsageId")
        values
          ('allowance-exp:custom-dec9', '${A}', 'Employee Allowance', 'old',
           1060, '2026-12-09', null, 'custom-dec9');
      `);
    },
  },
});

ok('Muse SQL 14 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (fn, args = {}) => (await rpc(db, A, fn, args)).rows[0].result;
const usage = async id => q1(
  `select "withinQuantity"::float8 as within_q, "overQuantity"::float8 as over_q,
          "chargeRate"::float8 as rate, "benefitCharge"::float8 as benefit,
          "overCharge"::float8 as over_charge, "amountPayable"::float8 as amount
     from public.allowance_usage where id = $1`, [id]);
const profile = async () => q1(
  `select "overuseChargeMode" as mode,
          "customOverMlRate"::float8 as ml_rate,
          "customOverCoilAmount"::float8 as coil_amount
     from public.employee_allowances where id = 'allow-custom-current'`);
const balance = async () => Number((await q1(
  `select "creditBalance"::float8 as b from public.customers
    where id = 'cust-custom-current'`)).b);
const profileArgs = extra => ({
  p_id: 'allow-custom-current', p_shop_id: A,
  p_customer_id: 'cust-custom-current', p_employee_name: 'Current Employee',
  p_monthly_ml_allowance: 20, p_coil_benefit_type: 'free',
  p_coil_monthly_limit: 1, p_coil_price: 0, p_is_active: true,
  p_employee_key: 'current-employee', p_overuse_mode: 'warn_record', ...extra,
});

// Existing profile defaults to custom Rs90/ml; Sabtain December recalculates.
let p = await profile();
ok('existing profile defaults to custom Rs90/ml, coil blank = sale price',
  p.mode === 'custom' && p.ml_rate === 90 && p.coil_amount === null);
ok('Sabtain December: 12 over x Rs90 = Rs1,080 payable',
  (await usage('custom-dec9')).amount === 630
  && (await usage('custom-dec10')).amount === 180
  && (await usage('custom-dec12')).amount === 270
  && Number((await q1(`select "creditBalance"::float8 as b from public.customers where id = 'cust-custom-sabtain'`)).b) === 1080);

// Current month at sale price first.
const currentMl = await call('upsert_allowance_usage', {
  p_id: 'custom-current-ml', p_shop_id: A,
  p_allowance_id: 'allow-custom-current', p_usage_date: today,
  p_kind: 'ml', p_quantity: 27, p_product_id: 'flavour-custom',
});
ok('current month default custom: over 7 x Rs90 = 630',
  Number(currentMl.chargeRate) === 90 && Number(currentMl.amountPayable) === 630
  && currentMl.overuseChargeMode === 'custom');

// Admin can choose sale price; current month recalculates, December stays.
await call('upsert_employee_allowance', profileArgs({
  p_overuse_charge_mode: 'sale_price',
}));
ok('sale-price option recalculates current month only (Rs100/ml after Muse SQL 27 refill correction)',
  (await usage('custom-current-ml')).rate === 100
  && (await usage('custom-current-ml')).amount === 700
  && (await usage('custom-dec12')).amount === 270);

// Switch to custom: current month recalculates, December does not.
const switched = await call('upsert_employee_allowance', profileArgs({
  p_overuse_charge_mode: 'custom',
  p_custom_over_ml_rate: 10, p_custom_over_coil_amount: 500,
}));
p = await profile();
const currentAfterCustom = await usage('custom-current-ml');
ok('custom mode saved and current month recalculated 7 x Rs10 = 70',
  switched.currentMonthRecalculated === true
  && p.mode === 'custom' && p.ml_rate === 10 && p.coil_amount === 500
  && currentAfterCustom.rate === 10 && currentAfterCustom.amount === 70);
ok('previous month keeps Rs90 breakdown after later custom switch',
  (await usage('custom-dec12')).rate === 90
  && (await usage('custom-dec12')).amount === 270);
ok('customer balance delta-exact after recalculation', await balance() === 70);

// New over coil uses custom amount, not selling price.
const currentCoil = await call('upsert_allowance_usage', {
  p_id: 'custom-current-coil', p_shop_id: A,
  p_allowance_id: 'allow-custom-current', p_usage_date: today,
  p_kind: 'coil', p_quantity: 2, p_product_id: 'coil-custom',
});
ok('custom over coil: 1 free + 1 x Rs500 custom amount',
  Number(currentCoil.withinQuantity) === 1
  && Number(currentCoil.overQuantity) === 1
  && Number(currentCoil.chargeRate) === 500
  && Number(currentCoil.amountPayable) === 500
  && Number(currentCoil.monthCharge) === 570);

// Old client profile save (original named args only) preserves custom.
await call('upsert_employee_allowance', profileArgs({}));
p = await profile();
ok('old-client profile save preserves custom mode/rates',
  p.mode === 'custom' && p.ml_rate === 10 && p.coil_amount === 500);

// Verify + combined expose mode/rates for employee portal/admin.
await call('set_employee_code', {
  p_allowance_id: 'allow-custom-current', p_shop_id: A, p_code: '761211',
});
const verified = await call('verify_employee_code', { p_shop_id: A, p_code: '761211' });
ok('verify returns custom mode/rates',
  verified.overuseChargeMode === 'custom'
  && Number(verified.customOverMlRate) === 10
  && Number(verified.customOverCoilAmount) === 500);
const combined = await call('get_employee_allowance_combined', {
  p_shop_id: A, p_employee_key: 'current-employee', p_month: currentMonth,
});
const shop = combined.shops.find(s => s.isThisShop);
ok('combined returns custom mode/rates + stored entry rate',
  shop.profile.overuseChargeMode === 'custom'
  && Number(shop.profile.customOverMlRate) === 10
  && shop.manualUsage.find(u => u.id === 'custom-current-ml').chargeRate === 10);

// Switch back to sale price: current month recalculates to sale rates.
await call('upsert_employee_allowance', profileArgs({
  p_overuse_charge_mode: 'sale_price',
  p_custom_over_ml_rate: 10, p_custom_over_coil_amount: 500,
}));
ok('switch back to sale price recalculates current month',
  (await usage('custom-current-ml')).rate === 100
  && (await usage('custom-current-ml')).amount === 700
  && (await usage('custom-current-coil')).rate === 800
  && (await usage('custom-current-coil')).amount === 800);

done();
