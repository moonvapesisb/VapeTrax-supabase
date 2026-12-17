// Muse SQL 28: contra settlement — customer credit in one shop
// settled against a payable in the linked shop, no cash movement.
// Zain case: Hostelcity (B) credit Rs 2,200 with a posted waiver and
// a stale stored balance; Barakahu (A) Zain vendor bill Rs 44,810;
// inter-shop 122,735 -> 124,935 both sides.
import { replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261217233000');
const A = MAIN_SHOP; // payable shop (Barakahu)
const B = 'd2d2d2d2-0000-4000-8000-000000000002'; // credit shop (Hostelcity)
const CASHIER = 'c1c1c1c1-0000-4000-8000-0000000000c1';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db);
ok('Muse SQL 28 exists and migrations apply twice', !!FILE);

await db.exec(`
  insert into auth.users (id,email) values
    ('${B}','hostelcity@example.invalid'), ('${CASHIER}','cashier@example.invalid')
  on conflict (id) do nothing;
  insert into public.settings ("shopId","shopName") values
    ('${A}','Fixture Barakahu'), ('${B}','Fixture Hostelcity')
  on conflict ("shopId") do update set "shopName"=excluded."shopName";
  insert into public.profiles (id,username,email,role,"shopId") values
    ('${B}','Hostel Admin','hostelcity@example.invalid','admin','${B}'),
    ('${CASHIER}','Cashier','cashier@example.invalid','cashier','${B}')
  on conflict (id) do update set role=excluded.role,"shopId"=excluded."shopId";
  insert into public.shop_links ("shopA","shopB")
    values (least('${A}'::uuid,'${B}'::uuid), greatest('${A}'::uuid,'${B}'::uuid))
  on conflict do nothing;
  insert into public.finance_accounts
    (id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope","counterpartyShopId","isOverdrawn","isArchived","createdAt","updatedAt")
  values
    ('c-hostel-payable','${A}','${A}','Hostelcity Payable','secondaryBank',-122735,'currentLiability','shopOnly','${B}',true,false,now(),now()),
    ('c-barakahu-receivable','${B}','${B}','Barakahu Receivable','secondaryBank',122735,'otherCurrentAsset','shopOnly','${A}',false,false,now(),now()),
    ('c-barakahu-cash','${A}','${A}','Shop Cash','secondaryBank',4960,'cash','shopOnly',null,false,false,now(),now()),
    ('c-hostel-cash','${B}','${B}','Shop Cash','secondaryBank',26440,'cash','shopOnly',null,false,false,now(),now()),
    ('c-hostel-online','${B}','${B}','Shop Online','secondaryBank',3400,'online','shopOnly',null,false,false,now(),now())
  on conflict (id) do update set balance=excluded.balance,
    "accountClass"=excluded."accountClass","counterpartyShopId"=excluded."counterpartyShopId";
  insert into public.customers
    (id,"shopId",name,phone,email,"creditBalance","createdAt","updatedAt")
  values ('zain-bahi','${B}','ZAIN BAHI','0300','',2200,now(),now())
  on conflict (id) do update set "creditBalance"=2200,"shopId"='${B}';
  insert into public.credits
    (id,"shopId","creditType","customerId","transactionType",amount,description,"createdAt","createdAtClient")
  values ('zain-given','${B}','customer','zain-bahi','given',2200,'Credit given',now(),now())
  on conflict (id) do nothing;
  insert into public.vendors (id,"shopId",name,"isActive","createdAt","updatedAt")
  values ('zain-vendor','${A}','Zain',true,now(),now())
  on conflict (id) do update set "shopId"='${A}';
  insert into public.bills
    (id,"shopId","vendorId",kind,category,description,amount,"amountPaid",status,"billDate","createdAt","updatedAt")
  values ('zain-bill','${A}','zain-vendor','inventory','Purchase','Zain stock purchase',44810,0,'unpaid',now(),now(),now())
  on conflict (id) do update set amount=44810,"amountPaid"=0,status='unpaid';
`);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const bal = async id => Number((await q1(
  `select balance::float8 b from public.finance_accounts where id=$1`, [id])).b);
const custBal = async () => Number((await q1(
  `select "creditBalance"::float8 b from public.customers where id='zain-bahi'`)).b);
const bill = async () => q1(
  `select "amountPaid"::float8 paid, status from public.bills where id='zain-bill'`);
const waiverState = async () => q1(`
  select (select status from public.credit_waivers where id='zain-waiver') status,
         (select count(*)::int from public.expenses
           where "creditWaiverId"='zain-waiver') expenses,
         (select count(*)::int from public.credits
           where id='waiver:zain-waiver') credit_rows`);

// Post the waiver, then simulate the stale stored balance seen live:
// history derived 0, stored creditBalance back at 2,200.
let res = await call(B, 'create_credit_waiver', {
  p_id: 'zain-waiver', p_shop_id: B, p_customer_id: 'zain-bahi',
  p_amount: 2200, p_reason: 'test waiver', p_occurred_at: new Date().toISOString(),
});
ok('waiver posted, stored balance 0', res.status === 'applied' && await custBal() === 0);
await db.exec(`update public.customers set "creditBalance"=2200 where id='zain-bahi'`);
ok('stale balance simulated: stored 2200, waiver expense present',
  await custBal() === 2200 && (await waiverState()).expenses === 1);

const args = {
  p_id: 'contra-zain-2200', p_credit_shop_id: B, p_payable_shop_id: A,
  p_customer_id: 'zain-bahi', p_payable_target_type: 'vendorBill',
  p_payable_target_id: 'zain-bill', p_amount: 2200,
  p_settlement_date: '2026-12-17T12:00:00+05:00',
  p_reference: null,
  p_note: 'Zain cross-shop settlement: Hostelcity Zain credit settled against Barakahu Zain payable, 17 Dec 2026',
  p_expected_customer_balance: 2200,
  p_expected_payable_outstanding: 44810,
  p_expected_inter_outstanding: 122735,
};

// Guards abort before anything posts.
await expectError('cashier cannot create contra settlement',
  () => call(CASHIER, 'create_contra_settlement', { ...args, p_id: 'contra-cashier' }),
  /admin|Cashier/i);
await expectError('expected customer balance mismatch aborts',
  () => call(B, 'create_contra_settlement',
    { ...args, p_id: 'contra-guard1', p_expected_customer_balance: 2000 }),
  /Customer balance changed/);
await expectError('expected payable mismatch aborts',
  () => call(B, 'create_contra_settlement',
    { ...args, p_id: 'contra-guard2', p_expected_payable_outstanding: 44000 }),
  /Payable balance changed/);
await expectError('expected inter-shop mismatch aborts',
  () => call(B, 'create_contra_settlement',
    { ...args, p_id: 'contra-guard3', p_expected_inter_outstanding: 122000 }),
  /Inter-shop balance changed/);
await expectError('amount above payable blocked',
  () => call(B, 'create_contra_settlement',
    { ...args, p_id: 'contra-big', p_amount: 999999,
      p_expected_customer_balance: null, p_expected_payable_outstanding: null,
      p_expected_inter_outstanding: null }),
  /more than/);
ok('guard failures changed nothing',
  await custBal() === 2200 && await bal('c-barakahu-receivable') === 122735
  && Number((await bill()).paid) === 0);

const opts = await call(B, 'get_contra_settlement_options', { p_shop_id: B });
const zainOpt = opts.customers.find(c => c.id === 'zain-bahi');
ok('options: Zain stored 2200 derived 0 with posted waiver',
  zainOpt && zainOpt.creditBalance === 2200 && zainOpt.derivedBalance === 0
  && zainOpt.postedWaivers.length === 1);
ok('options: other shop Zain bill 44810 + inter 122735',
  opts.otherShops[0].payables.some(p => p.targetId === 'zain-bill'
    && p.outstanding === 44810)
  && opts.otherShops[0].interReceivable.outstanding === 122735
  && opts.otherShops[0].interPayable.outstanding === 122735);

// Happy path: exact Zain posting.
res = await call(B, 'create_contra_settlement', args);
ok('create applied, waiver mode neutralisedStaleBalance',
  res.status === 'applied' && res.settlement.waiverMode === 'neutralisedStaleBalance');
ok('Zain credit 2200 -> 0', await custBal() === 0);
let ws = await waiverState();
ok('waiver reversed, expense + waiver credit row gone (no double expense)',
  ws.status === 'reversed' && ws.expenses === 0 && ws.credit_rows === 0);
ok('Zain bill paid 2200, outstanding 42610, partly_paid',
  Number((await bill()).paid) === 2200 && (await bill()).status === 'partly_paid');
ok('inter-shop 122735 -> 124935 both sides',
  await bal('c-barakahu-receivable') === 124935
  && await bal('c-hostel-payable') === -124935);
ok('cash/online untouched both shops',
  await bal('c-barakahu-cash') === 4960 && await bal('c-hostel-cash') === 26440
  && await bal('c-hostel-online') === 3400);
let row = await q1(`
  select (select count(*)::int from public.credits
           where "transactionType"='contraSettlement') contra_rows,
         (select count(*)::int from public.finance_transactions
           where "referenceType"='contraSettlement'
             and "referenceId"='contra-zain-2200') legs,
         (select count(*)::int from public.expenses
           where "shopId" in ('${A}','${B}')
             and category='Credit Waiver') waiver_expenses`);
ok('one contra credit row, two finance legs, no waiver expense',
  row.contra_rows === 1 && row.legs === 2 && row.waiver_expenses === 0);

res = await call(B, 'create_contra_settlement', args);
ok('duplicate retry is duplicate, balances unchanged',
  res.status === 'duplicate' && await custBal() === 0
  && await bal('c-barakahu-receivable') === 124935);

// Component rows guard-locked.
await expectError('direct delete of contra credit row blocked', async () => {
  await asUser(db, B, `delete from public.credits where id='contra-credit:contra-zain-2200'`);
}, /contra settlement|permission denied/i);

// Reverse restores everything exactly, waiver state included.
res = await call(B, 'reverse_contra_settlement',
  { p_id: 'contra-zain-2200', p_credit_shop_id: B, p_reason: 'test reverse' });
ws = await waiverState();
ok('reverse restores credit 2200, bill unpaid, inter 122735, waiver posted+expense',
  res.status === 'applied' && await custBal() === 2200
  && Number((await bill()).paid) === 0 && (await bill()).status === 'unpaid'
  && await bal('c-barakahu-receivable') === 122735
  && await bal('c-hostel-payable') === -122735
  && ws.status === 'posted' && ws.expenses === 1 && ws.credit_rows === 1);
res = await call(B, 'reverse_contra_settlement',
  { p_id: 'contra-zain-2200', p_credit_shop_id: B, p_reason: 'again' });
ok('second reverse is duplicate', res.status === 'duplicate');

// Re-post, edit amount 2200 -> 2000, then delete.
res = await call(B, 'create_contra_settlement', { ...args, p_id: 'contra-zain-edit' });
ok('re-post applied', res.status === 'applied' && await custBal() === 0);
res = await call(B, 'update_contra_settlement', {
  p_id: 'contra-zain-edit', p_credit_shop_id: B, p_amount: 2000,
  p_settlement_date: '2026-12-17T12:00:00+05:00',
  p_reference: null, p_note: 'corrected to 2000',
});
ws = await waiverState();
ok('edit 2000: credit 200 left, bill paid 2000, inter 124735, waiver back (amount no longer matches)',
  res.status === 'applied' && await custBal() === 200
  && Number((await bill()).paid) === 2000
  && await bal('c-barakahu-receivable') === 124735
  && ws.status === 'posted' && ws.expenses === 1);
res = await call(B, 'delete_contra_settlement',
  { p_id: 'contra-zain-edit', p_credit_shop_id: B, p_reason: 'test delete' });
ok('delete restores credit 2200, bill unpaid, inter 122735',
  res.status === 'applied' && await custBal() === 2200
  && Number((await bill()).paid) === 0
  && await bal('c-barakahu-receivable') === 122735
  && await bal('c-hostel-payable') === -122735);

// Consistent-waiver case: stored balance already 0, waiver posted.
await db.exec(`
  insert into public.customers
    (id,"shopId",name,phone,email,"creditBalance","createdAt","updatedAt")
  values ('cust-two','${B}','Customer Two','0301','',1000,now(),now())
  on conflict (id) do update set "creditBalance"=1000;
  insert into public.credits
    (id,"shopId","creditType","customerId","transactionType",amount,description,"createdAt","createdAtClient")
  values ('cust-two-given','${B}','customer','cust-two','given',1000,'Credit given',now(),now())
  on conflict (id) do nothing;
  insert into public.balance_sheet_opening_entries
    (id,"shopId","accountCode","accountName",section,"accountType","counterpartyName",amount,"openingDate",status)
  values ('zain-opening','${A}','2020','Vendor Payable','currentLiabilities','vendorPayable','Zain',5000,'2026-12-14','posted')
  on conflict (id) do update set amount=5000,status='posted';
`);
res = await call(B, 'create_credit_waiver', {
  p_id: 'cust-two-waiver', p_shop_id: B, p_customer_id: 'cust-two',
  p_amount: 1000, p_reason: 'test waiver two', p_occurred_at: new Date().toISOString(),
});
ok('consistent waiver posted, balance 0', res.status === 'applied');
res = await call(B, 'create_contra_settlement', {
  p_id: 'contra-cust-two', p_credit_shop_id: B, p_payable_shop_id: A,
  p_customer_id: 'cust-two', p_payable_target_type: 'openingEntry',
  p_payable_target_id: 'zain-opening', p_amount: 1000,
  p_settlement_date: '2026-12-17T12:00:00+05:00',
  p_expected_customer_balance: 0,
  p_expected_payable_outstanding: 5000,
  p_expected_inter_outstanding: 122735,
});
row = await q1(`
  select (select "creditBalance"::float8 from public.customers where id='cust-two') bal,
         (select status from public.credit_waivers where id='cust-two-waiver') wstatus,
         (select count(*)::int from public.expenses where "creditWaiverId"='cust-two-waiver') wexp,
         (select count(*)::int from public.liability_payments
           where id='contra-liabpay:contra-cust-two' and status='posted') lp`);
ok('consistent waiver: contra applied, balance 0, waiver reversed, expense gone, liability payment posted',
  res.status === 'applied' && res.settlement.waiverMode === 'reversedConsistent'
  && row.bal === 0 && row.wstatus === 'reversed' && row.wexp === 0 && row.lp === 1);
ok('inter-shop 122735 -> 123735', await bal('c-barakahu-receivable') === 123735
  && await bal('c-hostel-payable') === -123735);
res = await call(B, 'reverse_contra_settlement',
  { p_id: 'contra-cust-two', p_credit_shop_id: B, p_reason: 'test reverse two' });
row = await q1(`
  select (select "creditBalance"::float8 from public.customers where id='cust-two') bal,
         (select status from public.credit_waivers where id='cust-two-waiver') wstatus,
         (select count(*)::int from public.expenses where "creditWaiverId"='cust-two-waiver') wexp`);
ok('reverse consistent case restores balance 0 + waiver posted + expense',
  res.status === 'applied' && row.bal === 0 && row.wstatus === 'posted' && row.wexp === 1
  && await bal('c-barakahu-receivable') === 122735);

// Cashier cannot read the table.
const seen = await asUser(db, CASHIER,
  `select * from public.contra_settlements`).catch(e => e);
ok('cashier sees no contra settlement rows',
  seen instanceof Error || seen.rows.length === 0);
done();
