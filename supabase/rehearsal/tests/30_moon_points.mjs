// Muse SQL 27: Moon Points loyalty.
import { replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261217030000');
const A = MAIN_SHOP;
const B = 'b2b2b2b2-0000-4000-8000-0000000000b2';
const CASHIER = 'c1c1c1c1-0000-4000-8000-0000000000c1';
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db, {
  before: {
    // Seeded before SQL 27 runs: the guarded refill-price correction
    // must lift exactly the Rs 20/ml e-liquid row to Rs 100/ml.
    '20261217030000_muse_moon_points.sql': async (d) => {
      await d.exec(`
        insert into public.products
          (id, "shopId", name, category, "stockQuantity", "sellingPrice",
           "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
        values
          ('mp-juice-20', '${A}', 'Old Rate Juice', 'e-liquid', 500, 3000, 1500, '30ml', 20, 50),
          ('mp-juice-50', '${A}', 'Custom Rate Juice', 'e-liquid', 500, 3000, 1500, '30ml', 50, 50),
          ('mp-dev-20', '${A}', 'Device', 'device', 50, 4000, 2500, null, 20, 0)
        on conflict (id) do nothing;`);
    },
  },
});
ok('Muse SQL 27 exists and migrations apply twice', !!FILE);

await db.exec(`
  insert into auth.users (id,email) values
    ('${CASHIER}','cashier@example.invalid'), ('${B}','shopb@example.invalid')
    on conflict (id) do nothing;
  insert into public.profiles (id,username,email,role,"shopId") values
    ('${CASHIER}','Cashier','cashier@example.invalid','cashier','${A}'),
    ('${B}','Shop B Admin','shopb@example.invalid','admin','${B}')
    on conflict (id) do update set role=excluded.role,"shopId"=excluded."shopId";
  insert into public.settings ("shopId","shopName") values
    ('${A}','Moonvapes Hostelcity'), ('${B}','Moonvapes Barakahu')
    on conflict ("shopId") do update set "shopName"=excluded."shopName";
  insert into public.products
    (id, "shopId", name, category, "stockQuantity", "sellingPrice",
     "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
  values
    ('mp-juice', '${A}', 'Tokyo Mango', 'e-liquid', 10000, 3000, 1500, '30ml', 100, 50),
    ('mp-coil', '${A}', 'Argus Coil', 'coil', 500, 800, 400, null, 0, 0),
    ('mp-juice-b', '${B}', 'Tokyo Mango', 'e-liquid', 10000, 3000, 1500, '30ml', 100, 50)
  on conflict (id) do update set "stockQuantity"=10000;
`);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const expectError = async (label, fn, re) => {
  try { await fn(); ok(label, false, 'no error'); }
  catch (e) { ok(label, re.test(e.message), e.message); }
};
const pricePerMl = async id => Number((await q1(
  `select "pricePerMl"::float8 v from public.products where id=$1`, [id])).v);
ok('refill price: 20/ml e-liquid corrected to 100, others untouched',
  await pricePerMl('mp-juice-20') === 100
  && await pricePerMl('mp-juice-50') === 50
  && await pricePerMl('mp-dev-20') === 20);

const nowIso = () => new Date().toISOString();
const refill = (ml, productId = 'mp-juice') => ({
  productId, productName: 'Tokyo Mango', category: 'e-liquid',
  saleType: 'refill', refillAmount: ml, quantity: 1,
  unitPrice: ml * 100, costPrice: ml * 50,
  totalPrice: ml * 100, totalCost: ml * 50, profit: ml * 50,
});
const bottle = () => ({
  productId: 'mp-juice', productName: 'Tokyo Mango', category: 'e-liquid',
  saleType: 'full_bottle', refillAmount: null, bottleSize: 30, quantity: 1,
  unitPrice: 3000, costPrice: 1500, totalPrice: 3000, totalCost: 1500, profit: 1500,
});
const deductions = items => items.map(i => ({
  id: i.productId,
  deduction: i.saleType === 'refill' ? i.refillAmount * i.quantity
    : i.saleType === 'full_bottle' ? 30 * i.quantity : i.quantity,
}));
const saleData = (id, items, over = {}) => {
  const gross = items.reduce((s, i) => s + i.totalPrice, 0);
  const redeemValue = over.redeemValue ?? 0;
  return {
    id, customerId: null, totalAmount: gross - redeemValue,
    totalCOGS: items.reduce((s, i) => s + i.totalCost, 0),
    totalProfit: gross - redeemValue - items.reduce((s, i) => s + i.totalCost, 0),
    paymentMethod: 'cash', splitAmounts: null, items,
    saleDate: nowIso(), saleDateClient: nowIso(), createdAt: nowIso(),
    actorName: 'Owner', actorRole: 'admin',
    clientBuild: 'rehearsal-30', deviceId: 'rehearsal-30',
    ...over.data,
  };
};
const checkout = (uid, shop, data, loyalty) => call(uid, 'process_checkout_with_loyalty', {
  p_shop_id: shop, p_sale_data: data, p_product_updates: deductions(data.items),
  p_bottle_updates: [], p_inventory_logs: [],
  p_customer_id: data.customerId, p_credit_increment: 0, p_loyalty: loyalty,
});

// Settings defaults + role gates.
let res = await call(CASHIER, 'loyalty_get_settings', { p_shop_id: A });
ok('cashier reads settings: 3ml/Rs100/10pts/300 threshold/6mo',
  res.settings.fullRefillMl === 3 && res.settings.refillPricePerMl === 100
  && res.settings.pointsPerMl === 10
  && res.settings.freeRefillThresholdPoints === 300
  && res.settings.expiryMonths === 6 && res.enabledForShop === true);
await expectError('cashier cannot save settings',
  () => call(CASHIER, 'loyalty_save_settings',
    { p_shop_id: A, p_settings: { pointsPerMl: 99 } }),
  /Only the shop admin/);
await expectError('cashier cannot adjust points',
  () => call(CASHIER, 'loyalty_adjust_points',
    { p_shop_id: A, p_customer_id: 'x', p_points: 100, p_reason: 'test' }),
  /Only the shop admin/);
await expectError('cashier cannot open admin overview',
  () => call(CASHIER, 'loyalty_admin_overview', { p_shop_id: A }),
  /Only the shop admin/);

// Customer create/lookup (cashier allowed), duplicate blocked.
res = await call(CASHIER, 'loyalty_create_customer', {
  p_shop_id: A, p_name: 'Ali Raza', p_mobile: '0300-1234567',
  p_email: null, p_pin: '1234',
});
const cust = res.customer;
ok('customer created shared with QR + normalised mobile, balance 0',
  cust.mobile === '923001234567' && /^MP-/.test(cust.qrCode)
  && Number(cust.balancePoints) === 0 && cust.hasPin === true);
await expectError('duplicate mobile blocked with existing customer named',
  () => call(CASHIER, 'loyalty_create_customer',
    { p_shop_id: A, p_name: 'Ali Again', p_mobile: '+92 300 1234567' }),
  /already exists: Ali Raza/);
res = await call(CASHIER, 'loyalty_lookup_customer',
  { p_shop_id: A, p_query: cust.qrCode.toLowerCase() });
ok('lookup by QR code', res.found && res.customer.id === cust.id);
res = await call(CASHIER, 'loyalty_lookup_customer',
  { p_shop_id: A, p_query: '3001234567' });
ok('lookup by bare mobile', res.found && res.customer.id === cust.id);

// Earn: full refill 30, bottle 150; duplicate retry no double.
res = await checkout(CASHIER, A, saleData('mp-sale-1', [refill(3)]),
  { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('3ml refill earns 30, balance 30',
  Number(res.loyalty.earnPoints) === 30 && Number(res.loyalty.balancePoints) === 30);
res = await checkout(CASHIER, A, saleData('mp-sale-1', [refill(3)]),
  { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('duplicate checkout retry does not double-earn', res.status === 'duplicate');
res = await checkout(A, A, saleData('mp-sale-2', [bottle()]),
  { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('Rs3000 bottle earns 150, balance 180',
  Number(res.loyalty.earnPoints) === 150 && Number(res.loyalty.balancePoints) === 180);

// Redemption rules.
await expectError('redeem below min 100 blocked',
  () => checkout(A, A, saleData('mp-sale-x1', [bottle()], { redeemValue: 50 }),
    { customerId: cust.id, redeemPoints: 50, redeemValueRs: 50, freeRefill: false }),
  /Minimum redemption is 100/);
await expectError('redeem over 50% cap blocked',
  () => checkout(A, A, saleData('mp-sale-x2', [refill(3)], { redeemValue: 160 }),
    { customerId: cust.id, redeemPoints: 160, redeemValueRs: 160, freeRefill: false }),
  /At most 50 percent of this bill/);
await expectError('redeem over balance blocked',
  () => checkout(A, A, saleData('mp-sale-x3', [bottle()], { redeemValue: 500 }),
    { customerId: cust.id, redeemPoints: 500, redeemValueRs: 500, freeRefill: false }),
  /balance is 180/);
res = await checkout(A, A, saleData('mp-sale-3', [bottle()], { redeemValue: 100 }),
  { customerId: cust.id, redeemPoints: 100, redeemValueRs: 100, freeRefill: false });
ok('redeem 100 on bottle: payable 2900, earn 145 on paid part, balance 225',
  Number(res.loyalty.redeemValue) === 100
  && Number(res.loyalty.earnPoints) === 145
  && Number(res.loyalty.balancePoints) === 225);
let row = await q1(`select "totalAmount"::float8 total, "totalCOGS"::float8 cogs,
  "loyaltyGrossAmount"::float8 gross, "loyaltyRedeemPoints"::float8 rp,
  "loyaltyEarnPoints"::float8 ep from public.sales where id='mp-sale-3'`);
ok('sale row: net total 2900, COGS unchanged 1500, gross/redeem/earn stored',
  row.total === 2900 && row.cogs === 1500 && row.gross === 3000
  && row.rp === 100 && row.ep === 145);
row = await q1(`select coalesce(sum(amount),0)::float8 v
  from public.finance_transactions
  where "referenceId"='mp-sale-3' and "referenceType"='sale' and direction='in'`);
ok('cash leg is the payable 2900, not gross', row.v === 2900);

// Unpaid credit earns nothing.
res = await checkout(A, A,
  saleData('mp-sale-4', [refill(3)], { data: { paymentMethod: 'credit', customerId: 'walkin-credit' } }),
  { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('credit sale earns 0', Number(res.loyalty.earnPoints) === 0
  && Number(res.loyalty.balancePoints) === 225);

// Shared across shops: earn in B, balance is one account.
res = await checkout(B, B, saleData('mp-sale-b1', [refill(3, 'mp-juice-b')]),
  { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('earn in Barakahu lands on the shared balance (255)',
  Number(res.loyalty.balancePoints) === 255);

// Admin adjust to 300, free refill, reversal restores.
res = await call(A, 'loyalty_adjust_points', {
  p_shop_id: A, p_customer_id: cust.id, p_points: 45,
  p_reason: 'Opening goodwill',
});
ok('admin adjust +45 -> 300', Number(res.customer.balancePoints) === 300);
res = await checkout(A, A, saleData('mp-sale-5', [refill(3)], { redeemValue: 300 }),
  { customerId: cust.id, redeemPoints: 300, redeemValueRs: 300, freeRefill: true });
ok('free refill: 300 redeemed, payable 0, earn 0, balance 0',
  Number(res.loyalty.redeemPoints) === 300
  && Number(res.loyalty.earnPoints) === 0
  && Number(res.loyalty.balancePoints) === 0);
res = await call(A, 'loyalty_reverse_sale',
  { p_shop_id: A, p_sale_id: 'mp-sale-5', p_reason: 'Customer returned refill' });
ok('return reverses free refill: balance back to 300',
  res.status === 'applied' && Number(res.customer.balancePoints) === 300);
res = await call(A, 'loyalty_reverse_sale',
  { p_shop_id: A, p_sale_id: 'mp-sale-5', p_reason: 'again' });
ok('second reversal is a no-op', res.status === 'nothing');

// Portal login contract (anon). Failures return the same generic
// {error} (not raised, so the lockout counter commits).
res = await call(null, 'loyalty_portal_login',
  { p_mobile: '03001234567', p_pin: '9999' });
ok('portal wrong PIN generic error', res.error === 'Invalid mobile or PIN'
  && !res.customer);
res = await call(null, 'loyalty_portal_login',
  { p_mobile: '03219999999', p_pin: '1234' });
ok('portal unknown mobile same generic error',
  res.error === 'Invalid mobile or PIN' && !res.customer);
res = await call(null, 'loyalty_portal_login',
  { p_mobile: '0300-1234567', p_pin: '1234' });
ok('portal login returns contract shape, stamps 10/10 at 300',
  res.customer.name === 'Ali Raza' && res.customer.mobile === '923001234567'
  && res.customer.qr_code === cust.qrCode
  && Number(res.balance_points) === 300 && Number(res.balance_value) === 300
  && Number(res.free_refill_threshold) === 300
  && Number(res.full_refill_ml) === 3
  && res.stamps_progress.label === '10/10'
  && Number(res.stamps_progress.points) === 300
  && Array.isArray(res.history) && res.history.length > 0
  && res.history.every(h => 'created_at' in h && 'shop' in h && 'type' in h
    && 'points' in h && 'description' in h && 'expiry' in h));

// PIN lockout: success above cleared the counter; 5 wrong PINs lock
// the mobile for 15 minutes, correct PIN refused with same generic
// error during lock, login works again after lock expiry + resets.
for (let i = 0; i < 5; i++) {
  res = await call(null, 'loyalty_portal_login',
    { p_mobile: '03001234567', p_pin: '9999' });
}
ok('5 wrong PINs still generic error', res.error === 'Invalid mobile or PIN');
row = await q1(`select "failedAttempts"::int n, "lockedUntil" > now() locked
  from public.loyalty_portal_attempts
  where "mobileNormalized" = '923001234567'`);
ok('lockout recorded: 5 attempts, lockedUntil in future',
  row.n === 5 && row.locked === true);
res = await call(null, 'loyalty_portal_login',
  { p_mobile: '03001234567', p_pin: '1234' });
ok('correct PIN refused during lock, same generic error',
  res.error === 'Invalid mobile or PIN' && !res.customer);
await db.exec(`update public.loyalty_portal_attempts
  set "lockedUntil" = now() - interval '1 minute'
  where "mobileNormalized" = '923001234567'`);
res = await call(null, 'loyalty_portal_login',
  { p_mobile: '03001234567', p_pin: '1234' });
ok('login works after lock expiry', !!res.customer
  && Number(res.balance_points) === 300);
row = await q1(`select count(*)::int n from public.loyalty_portal_attempts
  where "mobileNormalized" = '923001234567'`);
ok('successful login clears attempt counter', row.n === 0);

// Settings versioning: future version editable/deletable, effective
// version locked, audit written, grandfathered value.
res = await call(A, 'loyalty_save_settings', {
  p_shop_id: A, p_settings: { pointsPerMl: 5 },
  p_effective_from: new Date(Date.now() + 86400000).toISOString(),
  p_scope: 'global', p_reason: 'Trial lower earn from tomorrow',
});
const futureId = res.settings.id;
ok('future settings version saved, current earn still 10/ml',
  Number(res.settings.pointsPerMl) === 5);
res = await call(A, 'loyalty_get_settings', { p_shop_id: A });
ok('effective settings unchanged until the date', Number(res.settings.pointsPerMl) === 10);
res = await call(A, 'loyalty_update_settings_version', {
  p_shop_id: A, p_id: futureId, p_settings: { pointsPerMl: 6 },
  p_reason: 'Correct the trial rate',
});
ok('future version edited', Number(res.settings.pointsPerMl) === 6);
res = await call(A, 'loyalty_delete_settings_version',
  { p_shop_id: A, p_id: futureId, p_reason: 'Trial cancelled' });
ok('future version deleted', res.status === 'deleted');
await expectError('effective version cannot be edited',
  () => call(A, 'loyalty_update_settings_version', {
    p_shop_id: A, p_id: 'moon-points-settings-v1',
    p_settings: { pointsPerMl: 1 }, p_reason: 'rewrite history',
  }), /already in effect/);
row = await q1(`select count(*)::int n from public.loyalty_settings_audit
  where action in ('create','update','delete')`);
ok('settings audit recorded create/update/delete', row.n >= 3);

// Point value change grandfathers existing lots.
res = await call(A, 'loyalty_save_settings', {
  p_shop_id: A, p_settings: { pointValueRs: 2 },
  p_scope: 'global', p_reason: 'Double point value from now',
});
res = await call(A, 'loyalty_lookup_customer', { p_shop_id: A, p_query: cust.qrCode });
ok('existing 300 points keep Rs1 value after point value doubles',
  Number(res.customer.balancePoints) === 300
  && Number(res.customer.balanceValue) === 300);
res = await call(A, 'loyalty_save_settings', {
  p_shop_id: A, p_settings: { pointValueRs: 1 },
  p_scope: 'global', p_reason: 'Restore approved value',
});
ok('point value restored', Number(res.settings.pointValueRs) === 1);

// Expiry: points adjusted with a past expiry expire on next touch.
res = await call(A, 'loyalty_adjust_points', {
  p_shop_id: A, p_customer_id: cust.id, p_points: 50,
  p_reason: 'Short-lived promo', p_expiry_months: -1,
});
res = await call(A, 'loyalty_lookup_customer', { p_shop_id: A, p_query: cust.qrCode });
ok('expired promo points leave the balance (back to 300)',
  Number(res.customer.balancePoints) === 300);
row = await q1(`select count(*)::int n from public.loyalty_ledger
  where "customerId"=$1 and type='expire'`, [cust.id]);
ok('expiry written to ledger', row.n >= 1);

// Employee allowance sale cannot carry points.
await db.exec(`
  insert into public.customers (id,"shopId",name,"creditBalance")
  values ('mp-sabtain','${A}','Sabtain',0)
  on conflict (id) do nothing;
  insert into public.employee_allowances
    (id,"shopId","customerId","employeeName","employeeKey","employeeCodeHash","isActive")
  values ('mp-allow-sabtain','${A}','mp-sabtain','Sabtain','sabtain','x',true)
  on conflict (id) do update set "isActive"=true;`);
await expectError('allowance sale with points blocked',
  () => checkout(A, A,
    saleData('mp-sale-x4', [refill(3)], { data: { customerId: 'mp-sabtain' } }),
    { customerId: cust.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false }),
  /employee allowance/);

// Clawback of spent points leaves a debt future earn offsets.
res = await call(A, 'loyalty_create_customer',
  { p_shop_id: A, p_name: 'Bilal', p_mobile: '0321-5555555' });
const cust2 = res.customer;
await checkout(A, A, saleData('mp-sale-6', [refill(3)]),
  { customerId: cust2.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
await call(A, 'loyalty_adjust_points', {
  p_shop_id: A, p_customer_id: cust2.id, p_points: -30, p_reason: 'Spent at counter',
});
res = await call(A, 'loyalty_reverse_sale',
  { p_shop_id: A, p_sale_id: 'mp-sale-6', p_reason: 'Returned after spending points' });
ok('clawback of spent earn leaves -30 balance',
  Number(res.customer.balancePoints) === -30);
res = await checkout(A, A, saleData('mp-sale-7', [refill(3)]),
  { customerId: cust2.id, redeemPoints: 0, redeemValueRs: 0, freeRefill: false });
ok('next earn offsets the debt to 0', Number(res.loyalty.balancePoints) === 0);

// Customer delete blocked with history, allowed without.
await expectError('delete customer with ledger blocked',
  () => call(A, 'loyalty_delete_customer',
    { p_shop_id: A, p_id: cust.id, p_reason: 'cleanup' }),
  /cannot be deleted/);
res = await call(A, 'loyalty_create_customer',
  { p_shop_id: A, p_name: 'No History', p_mobile: '0333-1111111' });
res = await call(A, 'loyalty_delete_customer',
  { p_shop_id: A, p_id: res.customer.id, p_reason: 'Created by mistake' });
ok('delete customer without history applied', res.status === 'deleted');

// Admin overview: liability + totals per shop.
res = await call(A, 'loyalty_admin_overview', { p_shop_id: A });
const liabilityTotal = res.liabilityByShop
  .reduce((s, r) => s + Number(r.outstandingPoints), 0);
ok('overview liability outstanding = 300 shared balance',
  liabilityTotal === 300 && res.customers.length >= 2
  && res.ledger.length > 0 && res.settingsVersions.length >= 3);
const issuedA = res.totalsByShop.find(r => r.shopId === A);
ok('overview issued/redeemed for shop A present',
  issuedA && Number(issuedA.issuedPoints) > 0
  && Number(issuedA.redeemedPoints) >= 100);

done();
