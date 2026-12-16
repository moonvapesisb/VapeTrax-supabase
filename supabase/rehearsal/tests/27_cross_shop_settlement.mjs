// Muse SQL 24: cross-shop owner settlement, both shops.
// Barakahu (A) Primary Online pays Talha Rs 300 instead of Hostelcity
// (B): A online + Hostelcity Payable fall; B Barakahu Receivable +
// Talha term loan fall; no B cash, no expense.
import { replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261216223000');
const A = MAIN_SHOP;
const B = 'd2d2d2d2-0000-4000-8000-000000000002';
const CASHIER = 'c1c1c1c1-0000-4000-8000-0000000000c1';
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db);
ok('Muse SQL 24 exists and migrations apply twice', !!FILE);

await db.exec(`
  insert into public.settings ("shopId","shopName") values ('${B}','Fixture Hostelcity')
    on conflict ("shopId") do update set "shopName"='Fixture Hostelcity';
  insert into public.shop_links ("shopA","shopB")
    values (least('${A}'::uuid,'${B}'::uuid), greatest('${A}'::uuid,'${B}'::uuid))
    on conflict do nothing;
  insert into auth.users (id,email) values ('${CASHIER}','cashier@example.invalid')
    on conflict (id) do nothing;
  insert into public.profiles (id,username,email,role,"shopId")
    values ('${CASHIER}','Cashier','cashier@example.invalid','cashier','${A}')
    on conflict (id) do update set role='cashier',"shopId"='${A}';
  insert into public.finance_accounts
    (id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope","counterpartyShopId","isOverdrawn","isArchived","createdAt","updatedAt")
  values
    ('x-primary','${A}','${A}','Primary Online','secondaryBank',2450,'online','shopOnly',null,false,false,now(),now()),
    ('x-hostel-payable','${A}','${A}','Hostelcity Payable','secondaryBank',-123035,'currentLiability','shopOnly','${B}',true,false,now(),now()),
    ('x-barakahu-receivable','${B}','${B}','Barakahu Receivable','secondaryBank',123035,'otherCurrentAsset','shopOnly','${A}',false,false,now(),now()),
    ('x-hostel-cash','${B}','${B}','Shop Cash','secondaryBank',31040,'cash','shopOnly',null,false,false,now(),now())
  on conflict (id) do update set balance=excluded.balance,
    "accountClass"=excluded."accountClass","counterpartyShopId"=excluded."counterpartyShopId";
  insert into public.balance_sheet_opening_entries
    (id,"shopId","accountCode","accountName",section,"accountType","counterpartyName",amount,"openingDate",status)
  values ('x-talha-loan','${B}','2110','Term Loan','nonCurrentLiabilities','loanPayable','Talha',121121.36,'2026-12-14','posted')
  on conflict (id) do update set amount=121121.36,status='posted';
`);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const bal = async id => Number((await q1(
  `select balance::float8 b from public.finance_accounts where id=$1`, [id])).b);
const loanOutstanding = async () => Number((await q1(`
  select (121121.36 - coalesce(sum(amount),0))::float8 v
    from public.liability_payments
   where "shopId"=$1 and "targetType"='openingEntry'
     and "targetId"='x-talha-loan' and status='posted'`, [B])).v);
const expectError = async (label, fn, re) => {
  try { await fn(); ok(label, false, 'no error'); }
  catch (e) { ok(label, re.test(e.message), e.message); }
};

const args = {
  p_id: 'x-settle-300', p_paying_shop_id: A, p_other_shop_id: B,
  p_source_account_id: 'x-primary', p_beneficiary_type: 'openingEntry',
  p_beneficiary_id: 'x-talha-loan', p_amount: 300,
  p_settlement_date: '2026-12-16T12:00:00+05:00',
  p_reference: 'Talha taken online', p_note: 'Barakahu paid Talha instead of Hostelcity',
};
let res = await call(A, 'create_cross_shop_settlement', args);
ok('create applied', res.status === 'applied');
ok('Barakahu Primary Online 2450 -> 2150', await bal('x-primary') === 2150);
ok('Hostelcity Payable 123035 -> 122735 owed',
  await bal('x-hostel-payable') === -122735);
ok('Barakahu Receivable 123035 -> 122735',
  await bal('x-barakahu-receivable') === 122735);
ok('Talha term loan 121121.36 -> 120821.36',
  Math.abs(await loanOutstanding() - 120821.36) < 0.001);
ok('Hostelcity cash untouched', await bal('x-hostel-cash') === 31040);
let row = await q1(`
  select count(*)::int n from public.finance_transactions
   where "referenceType"='crossShopSettlement' and "referenceId"='x-settle-300'`);
ok('exactly 3 finance legs, no expense rows', row.n === 3);
row = await q1(`
  select count(*)::int n from public.liability_payments
   where id in ('xsettle-pay:x-settle-300','xsettle-ben:x-settle-300')
     and status='posted'`);
ok('two component liability payments posted (one per shop)', row.n === 2);

res = await call(A, 'create_cross_shop_settlement', args);
ok('same id + payload is duplicate, balances unchanged',
  res.status === 'duplicate' && await bal('x-primary') === 2150);
await expectError('same id, different amount blocked',
  () => call(A, 'create_cross_shop_settlement', { ...args, p_amount: 301 }),
  /different details/);
await expectError('component payment cannot be reversed alone',
  () => call(A, 'reverse_liability_payment',
    { p_id: 'xsettle-pay:x-settle-300', p_shop_id: A, p_reason: 'x' }),
  /cross-shop settlement/);
await expectError('cashier cannot create settlement',
  () => call(CASHIER, 'create_cross_shop_settlement',
    { ...args, p_id: 'x-settle-cashier' }), /admin|Cashier/i);
await expectError('cashier cannot read options',
  () => call(CASHIER, 'get_cross_shop_settlement_options', { p_shop_id: A }),
  /admin|Cashier/i);
row = await q1(`select count(*)::int n from public.cross_shop_settlements`);
ok('cashier attempts created nothing', row.n === 1);

const opts = await call(A, 'get_cross_shop_settlement_options', { p_shop_id: A });
ok('options: other shop + Talha beneficiary + history',
  opts.otherShops.length === 1
  && opts.otherShops[0].beneficiaries.some(b => b.targetId === 'x-talha-loan'
      && Math.abs(b.outstanding - 120821.36) < 0.001)
  && opts.history.length === 1 && opts.history[0].isPayingShop === true);
const optsB = await call(B, 'get_cross_shop_settlement_options', { p_shop_id: B });
ok('other shop sees history read-only (not paying shop)',
  optsB.history.length === 1 && optsB.history[0].isPayingShop === false);

// Edit 300 -> 500: every balance moves by the extra 200 only.
res = await call(A, 'update_cross_shop_settlement', {
  p_id: 'x-settle-300', p_paying_shop_id: A,
  p_source_account_id: 'x-primary', p_beneficiary_type: 'openingEntry',
  p_beneficiary_id: 'x-talha-loan', p_amount: 500,
  p_settlement_date: '2026-12-16T12:00:00+05:00',
  p_reference: 'Talha taken online', p_note: 'corrected to 500',
});
ok('edit applied', res.status === 'applied');
ok('after edit: online 1950, payable/receivable 122535, loan 120621.36',
  await bal('x-primary') === 1950
  && await bal('x-hostel-payable') === -122535
  && await bal('x-barakahu-receivable') === 122535
  && Math.abs(await loanOutstanding() - 120621.36) < 0.001);

await expectError('amount above source balance blocked',
  () => call(A, 'create_cross_shop_settlement',
    { ...args, p_id: 'x-settle-big', p_amount: 999999 }),
  /more than Primary Online balance/);
await expectError('unlinked/other-shop mismatch blocked',
  () => call(A, 'create_cross_shop_settlement',
    { ...args, p_id: 'x-settle-same', p_other_shop_id: A }),
  /other linked shop/);

// Reverse restores both shops exactly.
res = await call(A, 'reverse_cross_shop_settlement',
  { p_id: 'x-settle-300', p_paying_shop_id: A, p_reason: 'test reverse' });
ok('reverse applied', res.status === 'applied');
ok('reverse restores 2450 / 123035 / 123035 / 121121.36',
  await bal('x-primary') === 2450
  && await bal('x-hostel-payable') === -123035
  && await bal('x-barakahu-receivable') === 123035
  && Math.abs(await loanOutstanding() - 121121.36) < 0.001);
res = await call(A, 'reverse_cross_shop_settlement',
  { p_id: 'x-settle-300', p_paying_shop_id: A, p_reason: 'again' });
ok('second reverse is duplicate', res.status === 'duplicate');

// Delete removes settlement + components, balances stay restored.
res = await call(A, 'delete_cross_shop_settlement',
  { p_id: 'x-settle-300', p_paying_shop_id: A, p_reason: 'test delete' });
row = await q1(`
  select (select count(*)::int from public.cross_shop_settlements) s,
         (select count(*)::int from public.liability_payments
           where id like 'xsettle-%') p`);
ok('delete applied, settlement + components gone',
  res.status === 'applied' && row.s === 0 && row.p === 0
  && await bal('x-primary') === 2450);
res = await call(A, 'delete_cross_shop_settlement',
  { p_id: 'x-settle-300', p_paying_shop_id: A });
ok('second delete is duplicate', res.status === 'duplicate');

// Cashier table read blocked by RLS.
const seen = await asUser(db, CASHIER,
  `select * from public.cross_shop_settlements`).catch(e => e);
ok('cashier sees no settlement rows',
  seen instanceof Error || seen.rows.length === 0);
done();
