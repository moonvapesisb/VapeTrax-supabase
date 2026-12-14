// Muse SQL 16: Edit Sale Receipt (admin-only atomic server command).
// Price/qty/refill edits, payment-method and customer changes, date
// change, chosen-account legs + per-account reversal, duplicate edit
// ids, cashier/other-shop refusal, stale edit, credit-paid guard,
// insufficient-stock increase, return receipts, allowance recalc.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261213200000');
const A = MAIN_SHOP;
const B = '55555555-5555-4555-8555-555555555555'; // other shop admin
const C = '66666666-6666-4666-8666-666666666666'; // cashier A
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db);
ok('Muse SQL 16 exists and all migrations apply twice', !!FILE);

const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const balance = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);
const stock = async id => Number((await q1(
  'select "stockQuantity"::float8 as s from public.products where id = $1', [id])).s);
const credit = async id => Number((await q1(
  'select "creditBalance"::float8 as c from public.customers where id = $1', [id])).c);
const saleRow = id => q1(
  `select "totalAmount"::float8 as total, "totalCOGS"::float8 as cogs,
          "totalProfit"::float8 as profit, "paymentMethod" as pm,
          "customerId" as customer, "updatedAt"::text as updated,
          to_char("saleDate" at time zone 'Asia/Karachi', 'YYYY-MM-DD') as day
     from public.sales where id = $1`, [id]);
const cashA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [A])).id;
const onlineA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [A])).id;

// Seed: other shop, cashier, products, customers, chosen accounts.
await db.exec(`
  insert into auth.users (id, email) values
    ('${B}', 'owner-b19@example.invalid'), ('${C}', 'cashier-a19@example.invalid')
  on conflict (id) do nothing;
  insert into public.profiles (id, username, role, "shopId") values
    ('${B}', 'ownerB19', 'admin', '${B}'),
    ('${C}', 'cashierA19', 'cashier', '${A}')
  on conflict (id) do update set role = excluded.role, "shopId" = excluded."shopId";
  insert into public.products
    (id, "shopId", name, category, "stockQuantity", "sellingPrice",
     "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
  values
    ('dev-a', '${A}', 'Device A', 'device', 100, 1500, 1000, null, 0, 0),
    ('dev-b', '${A}', 'Device B', 'device', 50, 900, 500, null, 0, 0),
    ('juice-a', '${A}', 'Juice A', 'e-liquid', 1000, 3000, 1595, '30ml', 100, 53)
  on conflict (id) do nothing;
  insert into public.bottles
    (id, "productId", "shopId", "bottleSize", "remainingMl", status)
  values ('bot-juice', 'juice-a', '${A}', 30, 30, 'opened')
  on conflict (id) do nothing;
  insert into public.customers (id, "shopId", name, phone, "creditBalance") values
    ('cust-a19', '${A}', 'Customer A19', '00002', 0),
    ('cust-b19', '${A}', 'Customer B19', '00003', 0),
    ('cust-paid19', '${A}', 'Customer Paid19', '00004', 0),
    ('cust-emp19', '${A}', 'Employee19', '00005', 0)
  on conflict (id) do nothing;
  insert into public.finance_accounts
    (id, "shopId", "ownerShopId", name, type, "bankName", balance,
     "isOverdrawn", "isArchived", "accountClass", "shareScope",
     "accessScope", "createdAt", "updatedAt")
  values
    ('askari-19', '${A}', '${A}', 'Askari Bank A19', 'secondaryBank',
     'Askari Bank', 0, false, false, 'online', 'shopOnly', 'adminOnly', now(), now()),
    ('easy-19', '${A}', '${A}', 'Shop Easypaisa 19', 'secondaryBank',
     'Easypaisa', 0, false, false, 'online', 'shopOnly', 'allStaff', now(), now())
  on conflict (id) do nothing;
`);

// Payload builders (same item JSON shape as checkout / the UI).
const regular = (pid, name, qty, unit, cost) => ({
  productId: pid, productName: name, category: 'device', quantity: qty,
  unitPrice: unit, costPrice: cost, totalPrice: unit * qty,
  totalCost: cost * qty, profit: (unit - cost) * qty, saleType: 'regular',
});
const refill = (ml, qty, unit, cost, bottleChanges = []) => ({
  productId: 'juice-a', productName: 'Juice A', category: 'e-liquid',
  quantity: qty, unitPrice: unit, costPrice: cost, totalPrice: unit * qty,
  totalCost: cost * qty, profit: (unit - cost) * qty, saleType: 'refill',
  refillAmount: ml, bottleSize: 30, bottleChanges,
});
const deductions = items => {
  const byId = {};
  for (const i of items) {
    const d = i.saleType === 'refill' ? i.refillAmount * i.quantity
      : i.saleType === 'full_bottle' ? (i.bottleSize || 30) * i.quantity
      : i.quantity;
    byId[i.productId] = (byId[i.productId] || 0) + d;
  }
  return Object.entries(byId).map(([id, deduction]) => ({ id, deduction }));
};
const saleData = (id, items, over = {}) => ({
  id, customerId: null,
  totalAmount: items.reduce((s, i) => s + i.totalPrice, 0),
  totalCOGS: items.reduce((s, i) => s + i.totalCost, 0),
  totalProfit: items.reduce((s, i) => s + i.profit, 0),
  paymentMethod: 'cash', splitAmounts: null, items,
  saleDate: '2026-10-05T10:00:00.000Z',
  saleDateClient: '2026-10-05T10:00:00.000Z',
  createdAt: '2026-10-05T10:00:00.000Z',
  actorName: 'Owner A19', actorRole: 'admin',
  clientBuild: 'rehearsal-19', deviceId: 'rehearsal-19',
  ...over,
});
const creditOf = d => d.paymentMethod === 'credit' ? d.totalAmount
  : d.paymentMethod === 'split' ? d.splitAmounts.credit : 0;
const checkout = (uid, data, bottleUpdates = []) => call(uid, 'process_checkout', {
  p_shop_id: A, p_sale_data: data, p_product_updates: deductions(data.items),
  p_bottle_updates: bottleUpdates, p_inventory_logs: [],
  p_customer_id: data.customerId, p_credit_increment: creditOf(data),
});
const edit = async (uid, data, editId, over = {}) => call(uid, 'edit_sale_receipt', {
  p_shop_id: A, p_sale_id: data.id, p_edit_id: editId,
  p_expected_updated_at: over.expected ?? (await saleRow(data.id))?.updated ?? null,
  p_sale_data: data,
  p_product_updates: over.productUpdates ?? deductions(data.items),
  p_bottle_updates: over.bottleUpdates ?? [],
  p_inventory_logs: [],
});

// 1. Price-only edit: finance net correct, stock unchanged, COGS
// recomputed server-side even when the client sends wrong COGS.
{
  const cash0 = await balance(cashA);
  await checkout(A, saleData('sale19-price', [regular('dev-a', 'Device A', 2, 1500, 1000)]));
  const stockAfterSale = await stock('dev-a');
  const edited = saleData('sale19-price', [regular('dev-a', 'Device A', 2, 1600, 1000)],
    { totalCOGS: 1, totalProfit: 1 });
  const r = await edit(A, edited, 'edit19-price-1');
  ok('price-only edit applied with old/new totals',
    r.status === 'applied' && Number(r.oldTotal) === 3000 && Number(r.newTotal) === 3200);
  ok('price-only edit: cash net is the new total, stock unchanged',
    (await balance(cashA)) === cash0 + 3200 && (await stock('dev-a')) === stockAfterSale);
  const row = await saleRow('sale19-price');
  ok('price-only edit: COGS/profit recomputed server-side',
    row.total === 3200 && row.cogs === 2000 && row.profit === 1200);
  const audit = await q1(
    `select "oldSale"->>'totalAmount' as old_total, "newSale"->>'totalAmount' as new_total
       from private.sale_edits where "editId" = 'edit19-price-1'`);
  ok('edit audit row records old and new receipt',
    audit.old_total === '3000' && audit.new_total === '3200');

  // Duplicate retry of the same edit id: no double effects, even
  // though expected_updated_at is now stale.
  const dup = await edit(A, edited, 'edit19-price-1',
    { expected: '2026-01-01T00:00:00.000Z' });
  ok('duplicate edit id is a no-op duplicate',
    dup.status === 'duplicate' && Number(dup.newTotal) === 3200
    && (await balance(cashA)) === cash0 + 3200
    && (await stock('dev-a')) === stockAfterSale);
  await expectError('edit id reused for a different sale is refused',
    () => edit(A, saleData('sale19-other', [regular('dev-b', 'Device B', 1, 900, 500)]),
      'edit19-price-1'),
    /already used for a different sale/);
}

// 2. Items/quantity change: stock moves both ways.
{
  const cash0 = await balance(cashA);
  const devA0 = await stock('dev-a'); const devB0 = await stock('dev-b');
  await checkout(A, saleData('sale19-qty', [
    regular('dev-a', 'Device A', 1, 1500, 1000),
    regular('dev-b', 'Device B', 1, 900, 500)]));
  await edit(A, saleData('sale19-qty', [regular('dev-a', 'Device A', 3, 1500, 1000)]),
    'edit19-qty-1');
  ok('qty/items edit: stock both ways and cash net',
    (await stock('dev-a')) === devA0 - 3 && (await stock('dev-b')) === devB0
    && (await balance(cashA)) === cash0 + 4500);
}

// 3. Refill ml change: product ml and bottle ml correct.
{
  const juice0 = await stock('juice-a');
  const bc = after => [{ bottleId: 'bot-juice', beforeRemainingMl: 30,
    afterRemainingMl: after, beforeStatus: 'opened', afterStatus: 'opened' }];
  await checkout(A, saleData('sale19-refill', [refill(5, 1, 500, 265, bc(25))]),
    [{ id: 'bot-juice', productId: 'juice-a', remainingMl: 25, status: 'opened', bottleSize: 30 }]);
  await edit(A, saleData('sale19-refill', [refill(8, 1, 800, 424, bc(22))]),
    'edit19-refill-1',
    { bottleUpdates: [{ id: 'bot-juice', productId: 'juice-a', remainingMl: 22, status: 'opened', bottleSize: 30 }] });
  const bottle = Number((await q1(
    `select "remainingMl"::float8 as ml from public.bottles where id = 'bot-juice'`)).ml);
  ok('refill edit: stock ml and bottle ml follow the new refill',
    (await stock('juice-a')) === juice0 - 8 && bottle === 22);
}

// 4-7. Payment-method changes and split edit.
{
  const cash0 = await balance(cashA); const online0 = await balance(onlineA);
  await checkout(A, saleData('sale19-c2o', [regular('dev-b', 'Device B', 1, 900, 500)]));
  await edit(A, saleData('sale19-c2o', [regular('dev-b', 'Device B', 1, 900, 500)],
    { paymentMethod: 'online' }), 'edit19-c2o-1');
  ok('cash->online edit moves the money',
    (await balance(cashA)) === cash0 && (await balance(onlineA)) === online0 + 900);
}
{
  const cash0 = await balance(cashA); const cust0 = await credit('cust-a19');
  await checkout(A, saleData('sale19-c2cr', [regular('dev-b', 'Device B', 1, 900, 500)]));
  await edit(A, saleData('sale19-c2cr', [regular('dev-b', 'Device B', 1, 900, 500)],
    { paymentMethod: 'credit', customerId: 'cust-a19' }), 'edit19-c2cr-1');
  ok('cash->credit edit: cash back, customer owes',
    (await balance(cashA)) === cash0 && (await credit('cust-a19')) === cust0 + 900);
}
{
  const cash0 = await balance(cashA); const cust0 = await credit('cust-a19');
  await checkout(A, saleData('sale19-cr2c', [regular('dev-b', 'Device B', 1, 900, 500)],
    { paymentMethod: 'credit', customerId: 'cust-a19' }));
  await edit(A, saleData('sale19-cr2c', [regular('dev-b', 'Device B', 1, 900, 500)]),
    'edit19-cr2c-1');
  ok('credit->cash edit: credit cleared, cash in',
    (await credit('cust-a19')) === cust0 && (await balance(cashA)) === cash0 + 900);
}
{
  const cash0 = await balance(cashA); const online0 = await balance(onlineA);
  const cust0 = await credit('cust-b19');
  await checkout(A, saleData('sale19-split', [regular('dev-a', 'Device A', 1, 1500, 1000)],
    { paymentMethod: 'split', customerId: 'cust-b19',
      splitAmounts: { cash: 500, online: 500, credit: 500 } }));
  await edit(A, saleData('sale19-split', [regular('dev-a', 'Device A', 1, 1800, 1000)],
    { paymentMethod: 'split', customerId: 'cust-b19',
      splitAmounts: { cash: 600, online: 700, credit: 500 } }), 'edit19-split-1');
  ok('split edit: cash/online legs and credit balance correct',
    (await balance(cashA)) === cash0 + 600
    && (await balance(onlineA)) === online0 + 700
    && (await credit('cust-b19')) === cust0 + 500);
}

// 8. Customer change on a credit sale.
{
  const a0 = await credit('cust-a19'); const b0 = await credit('cust-b19');
  await checkout(A, saleData('sale19-cust', [regular('dev-b', 'Device B', 1, 900, 500)],
    { paymentMethod: 'credit', customerId: 'cust-a19' }));
  await edit(A, saleData('sale19-cust', [regular('dev-b', 'Device B', 1, 900, 500)],
    { paymentMethod: 'credit', customerId: 'cust-b19' }), 'edit19-cust-1');
  ok('customer change moves the credit',
    (await credit('cust-a19')) === a0 && (await credit('cust-b19')) === b0 + 900);
}

// 9. Date change across a month boundary.
{
  const cash0 = await balance(cashA);
  await checkout(A, saleData('sale19-date', [regular('dev-b', 'Device B', 1, 900, 500)],
    { saleDate: '2026-10-31T10:00:00.000Z', saleDateClient: '2026-10-31T10:00:00.000Z' }));
  await edit(A, saleData('sale19-date', [regular('dev-b', 'Device B', 1, 900, 500)],
    { saleDate: '2026-11-01T10:00:00.000Z', saleDateClient: '2026-11-01T10:00:00.000Z' }),
    'edit19-date-1');
  const leg = await q1(
    `select to_char(max("occurredAt") at time zone 'Asia/Karachi', 'YYYY-MM-DD') as day
       from public.finance_transactions
      where "referenceId" = 'sale19-date' and "referenceType" = 'sale'`);
  ok('date edit across month boundary moves sale and finance leg',
    (await saleRow('sale19-date')).day === '2026-11-01' && leg.day === '2026-11-01'
    && (await balance(cashA)) === cash0 + 900);
}

// 10. Account choice: onto a secondaryBank/adminOnly account, back
// off it, onto it again, then delete reverses the right account.
{
  const online0 = await balance(onlineA); const askari0 = await balance('askari-19');
  const items = [regular('dev-a', 'Device A', 1, 1500, 1000)];
  await checkout(A, saleData('sale19-acct', items, { paymentMethod: 'online' }));
  await edit(A, saleData('sale19-acct', items,
    { paymentMethod: 'online', onlineAccountId: 'askari-19' }), 'edit19-acct-1');
  ok('edit onto adminOnly secondary account: primary reversed, Askari credited',
    (await balance(onlineA)) === online0 && (await balance('askari-19')) === askari0 + 1500);
  await edit(A, saleData('sale19-acct', items, { paymentMethod: 'online' }),
    'edit19-acct-2');
  ok('re-edit off adminOnly account: Askari reversed per-account, primary credited',
    (await balance('askari-19')) === askari0 && (await balance(onlineA)) === online0 + 1500);
  await edit(A, saleData('sale19-acct', items,
    { paymentMethod: 'online', onlineAccountId: 'askari-19' }), 'edit19-acct-3');
  const del = await call(A, 'process_reversal', {
    p_shop_id: A, p_sale_id: 'sale19-acct', p_delete_sale: true,
    p_inventory_logs: null, p_bottle_updates: null, p_product_updates: null,
    p_customer_id: null, p_credit_decrement: 0,
  });
  ok('delete after account-choice edit reverses the chosen account',
    del.status === 'applied' && (await balance('askari-19')) === askari0
    && (await balance(onlineA)) === online0 && !(await saleRow('sale19-acct')));
}

// 11-13. Cashier refused, other-shop admin refused, stale blocked.
{
  await checkout(A, saleData('sale19-guard', [regular('dev-b', 'Device B', 1, 900, 500)]));
  const attempt = saleData('sale19-guard', [regular('dev-b', 'Device B', 1, 1000, 500)]);
  await expectError('cashier edit refused',
    () => edit(C, attempt, 'edit19-guard-cashier'),
    /Only the shop admin can delete or edit a sale/);
  await expectError('other-shop admin edit refused',
    () => edit(B, attempt, 'edit19-guard-other'),
    /Unauthorized shop access/);
  await expectError('stale expected_updated_at blocked',
    () => edit(A, attempt, 'edit19-guard-stale',
      { expected: '2026-01-01T00:00:00.000Z' }),
    /changed since you opened it/);
  await expectError('split parts not adding up blocked',
    () => edit(A, saleData('sale19-guard', [regular('dev-b', 'Device B', 1, 1000, 500)],
      { paymentMethod: 'split', splitAmounts: { cash: 400, online: 400, credit: 0 } }),
      'edit19-guard-split'),
    /do not add up/);
  await expectError('future sale date blocked',
    () => edit(A, saleData('sale19-guard', [regular('dev-b', 'Device B', 1, 1000, 500)],
      { saleDate: new Date(Date.now() + 86400000).toISOString() }),
      'edit19-guard-future'),
    /cannot be in the future/);
  await expectError('missing product blocked',
    () => edit(A, saleData('sale19-guard', [regular('gone-19', 'Gone', 1, 100, 50)]),
      'edit19-guard-product'),
    /no longer available/);
  await expectError('stock deduction mismatch blocked',
    () => edit(A, attempt, 'edit19-guard-deduction',
      { productUpdates: [{ id: 'dev-b', deduction: 5 }] }),
    /does not match the edited items/);
  ok('refused edits leave the sale unchanged',
    (await saleRow('sale19-guard')).total === 900);
}

// 14. Credit-paid guard: partly paid credit cannot shrink.
{
  await checkout(A, saleData('sale19-paid', [regular('dev-a', 'Device A', 1, 1500, 1000)],
    { paymentMethod: 'credit', customerId: 'cust-paid19' }));
  // Simulate Rs 1,000 of the credit being paid back.
  await db.exec(`update public.customers set "creditBalance" = 500
                  where id = 'cust-paid19'`);
  await expectError('reducing partly-paid credit blocked',
    () => edit(A, saleData('sale19-paid', [regular('dev-a', 'Device A', 1, 1000, 1000)],
      { paymentMethod: 'credit', customerId: 'cust-paid19' }), 'edit19-paid-1'),
    /already been partly paid/);
  ok('credit-paid guard leaves sale and balance unchanged',
    (await saleRow('sale19-paid')).total === 1500
    && (await credit('cust-paid19')) === 500);
}

// 15. Insufficient-stock increase blocked, sale unchanged.
{
  const devB0 = await stock('dev-b');
  await checkout(A, saleData('sale19-stock', [regular('dev-b', 'Device B', 1, 900, 500)]));
  const tooMany = Math.floor(devB0) + 5;
  await expectError('quantity increase beyond restored stock blocked',
    () => edit(A, saleData('sale19-stock',
      [regular('dev-b', 'Device B', tooMany, 900, 500)]), 'edit19-stock-1'),
    /Not enough stock for Device B/);
  ok('insufficient-stock edit rolls back fully',
    (await saleRow('sale19-stock')).total === 900
    && (await stock('dev-b')) === devB0 - 1);
}

// 16. Return receipts cannot be edited.
{
  await db.exec(`
    insert into public.sales
      (id, "shopId", "customerId", "totalAmount", "paymentMethod", items,
       "saleDate", "totalCOGS", "totalProfit", "actorName", "actorRole")
    values ('sale19-return', '${A}', null, 900, 'return',
      '[{"productId":"dev-b","productName":"Device B","quantity":1,"unitPrice":900,"totalPrice":900,"totalCost":500,"saleType":"regular"}]'::jsonb,
      '2026-10-05T10:00:00Z', 500, 400, 'Owner A19', 'admin')
    on conflict (id) do nothing`);
  await expectError('return sale edit blocked',
    () => edit(A, saleData('sale19-return', [regular('dev-b', 'Device B', 1, 1000, 500)]),
      'edit19-return-1'),
    /Return receipts cannot be edited/);
}

// 17. Allowance: derived receipt usage changes after editing an
// employee credit sale (recalculation runs inside the edit).
{
  await db.exec(`
    insert into public.employee_allowances
      (id, "shopId", "customerId", "employeeName", "employeeKey",
       "monthlyMlAllowance", "coilBenefitType", "coilMonthlyLimit",
       "coilPrice", "isActive", "overuseMode")
    values ('allow-emp19', '${A}', 'cust-emp19', 'Employee19', 'employee19',
            20, 'none', 0, 0, true, 'warn_record')
    on conflict (id) do nothing`);
  // Employee credit receipt: 15ml refill on credit (derived usage).
  await checkout(A, saleData('sale19-emp', [refill(15, 1, 1350, 795)],
    { paymentMethod: 'credit', customerId: 'cust-emp19' }));
  // Manual usage later in the month: 10ml, so 5 within + 5 over.
  await db.exec(`
    insert into public.allowance_usage
      (id, "shopId", "allowanceId", "customerId", "usageDate", kind,
       quantity, "productId", "productName", "stockDeducted",
       "amountPayable", note)
    values ('emp19-manual', '${A}', 'allow-emp19', 'cust-emp19',
            '2026-10-10', 'ml', 10, 'juice-a', 'Juice A', false, 0, 'manual')
    on conflict (id) do nothing;
    select private.allowance_recalculate_month(
      '${A}', 'employee19', '2026-10', 'Owner A19', 'admin', '${A}')`);
  const usage = () => q1(
    `select "withinQuantity"::float8 as within_q, "overQuantity"::float8 as over_q,
            "amountPayable"::float8 as amount
       from public.allowance_usage where id = 'emp19-manual'`);
  const before = await usage();
  ok('allowance derived usage: 15ml receipt leaves 5 within + 5 over x Rs90',
    before.within_q === 5 && before.over_q === 5 && before.amount === 450);
  // Edit the receipt down to 5ml: the manual entry is all within now.
  await edit(A, saleData('sale19-emp', [refill(5, 1, 450, 265)],
    { paymentMethod: 'credit', customerId: 'cust-emp19' }), 'edit19-emp-1');
  const after = await usage();
  ok('editing employee credit sale recalculates allowance usage',
    after.within_q === 10 && after.over_q === 0 && after.amount === 0
    && (await credit('cust-emp19')) === 450);
}

// 18. Checkout account choice guards: cashier passing an adminOnly
// account is refused (sale rolled back); cashier with no account ids
// behaves exactly as before.
{
  const cash0 = await balance(cashA);
  await expectError('cashier checkout onto adminOnly account refused',
    () => checkout(C, saleData('sale19-cashier-acct',
      [regular('dev-b', 'Device B', 1, 900, 500)],
      { paymentMethod: 'online', onlineAccountId: 'askari-19' })),
    /owner\/admin only/);
  ok('refused cashier checkout left no sale',
    !(await saleRow('sale19-cashier-acct')));
  const r = await checkout(C, saleData('sale19-cashier-ok',
    [regular('dev-b', 'Device B', 1, 900, 500)]));
  ok('cashier checkout with no account ids still lands in Shop Cash',
    r.status === 'applied' && (await balance(cashA)) === cash0 + 900);
}

done();
