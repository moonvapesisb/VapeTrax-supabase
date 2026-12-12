// Muse SQL 11: Account Reconciliation — day-end cash + customer cash exchange.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212110000');
const A = MAIN_SHOP;
const B = '55555555-5555-4555-8555-555555555555'; // linked shop
const C = '66666666-6666-4666-8666-666666666666'; // cashier A
const X = '88888888-8888-4888-8888-888888888888'; // stranger
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212110000_muse_day_end_cash_reconciliation.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values
          ('${B}', 'recon-b@example.invalid'),
          ('${C}', 'recon-c@example.invalid'),
          ('${X}', 'recon-x@example.invalid');
        insert into public.profiles (id, username, role, "shopId") values
          ('${B}', 'ownerB', 'admin', '${B}'),
          ('${C}', 'cashierA', 'cashier', '${A}'),
          ('${X}', 'ownerX', 'admin', '${X}');
        insert into public.shop_links ("shopA", "shopB") values
          (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid));
      `);
    },
  },
});

ok('Muse SQL 11 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const balance = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);

// Accounts: A shopCash + primaryOnline auto-created; add shared/other online + asset.
const cashA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [A])).id;
const onlineA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [A])).id;
await db.exec(`
  insert into public.finance_accounts
    (id, "shopId", "ownerShopId", name, type, balance, "isOverdrawn", "isArchived",
     "accountClass", "shareScope", "createdAt", "updatedAt")
  values
    ('recon-shared-online', '${B}', '${B}', 'Askari Bank B', 'secondaryBank', 3000, false, false,
     'online', 'sharedLinked', now(), now()),
    ('recon-shoponly-online', '${B}', '${B}', 'B Private Online', 'secondaryBank', 9000, false, false,
     'online', 'shopOnly', now(), now()),
    ('recon-receivable', '${A}', '${A}', 'B Receivable', 'secondaryBank', 50000, false, false,
     'otherCurrentAsset', 'shopOnly', now(), now());
  update public.finance_accounts set balance = 0 where id in ('${cashA}', '${onlineA}');
`);

// Seed ledger: opening yesterday + today movements (Asia/Karachi).
await db.exec(`
  insert into public.finance_transactions
    (id, "shopId", "ownerShopId", "accountId", type, direction, amount,
     description, "referenceType", "occurredAt", "createdAt", "updatedAt")
  values
    ('recon-open', '${A}', '${A}', '${cashA}', 'opening', 'in', 10000,
     'Opening', 'opening',
     ((now() at time zone 'Asia/Karachi')::date - 1 + time '12:00') at time zone 'Asia/Karachi',
     now(), now()),
    ('recon-sale', '${A}', '${A}', '${cashA}', 'sale', 'in', 9150,
     'Sale #AAA111', 'sale', now(), now(), now()),
    ('recon-split', '${A}', '${A}', '${cashA}', 'sale', 'in', 500,
     'Sale #BBB222 (Cash)', 'sale', now(), now(), now()),
    ('recon-credit', '${A}', '${A}', '${cashA}', 'creditPayment', 'in', 1800,
     'Credit received', 'credit', now(), now(), now()),
    ('recon-exp', '${A}', '${A}', '${cashA}', 'expense', 'out', 700,
     'Tea', 'expense', now(), now(), now()),
    ('recon-online-open', '${A}', '${A}', '${onlineA}', 'opening', 'in', 5000,
     'Opening', 'opening',
     ((now() at time zone 'Asia/Karachi')::date - 1 + time '12:00') at time zone 'Asia/Karachi',
     now(), now());
  insert into public.sales
    (id, "shopId", "totalAmount", "paymentMethod", "saleDate", "createdAt")
  values ('recon-online-sale', '${A}', 3700, 'online', now(), now());
`);
const today = (await q1(
  `select (now() at time zone 'Asia/Karachi')::date::text as d`)).d;

// Cashier account list: own cash + own online + shared online, no private B.
const accounts = await call(C, 'get_account_reconciliation_accounts', { p_shop_id: A });
ok('cashier sees Shop Cash only as cash account',
  accounts.cashAccounts.length === 1 && accounts.cashAccounts[0].id === cashA);
ok('all available online accounts listed (own + shared, not other-shop private)',
  accounts.onlineAccounts.some(a => a.id === onlineA)
  && accounts.onlineAccounts.some(a => a.id === 'recon-shared-online')
  && !accounts.onlineAccounts.some(a => a.id === 'recon-shoponly-online'));

// Customer needs cash: give 2000 cash, receive 2050 online (shared) -> fee 50.
const ex1 = await call(C, 'create_customer_cash_exchange', {
  p_id: 'ex-1', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cashA, p_online_account_id: 'recon-shared-online',
  p_cash_amount: 2000, p_online_amount: 2050, p_customer_name: 'Walk-in',
});
ok('exchange posted with fee 50', ex1.status === 'applied' && Number(ex1.exchange.feeAmount) === 50);
ok('cash down 2000, shared online up 2050',
  (await balance(cashA)) === 10000 + 9150 + 500 + 1800 - 700 - 2000
  && (await balance('recon-shared-online')) === 5050);
const dupEx = await call(C, 'create_customer_cash_exchange', {
  p_id: 'ex-1', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cashA, p_online_account_id: 'recon-shared-online',
  p_cash_amount: 2000, p_online_amount: 2050,
});
ok('duplicate exchange does not double-post', dupEx.status === 'duplicate'
  && (await balance('recon-shared-online')) === 5050);

// Preview detail reconciles.
const preview = await call(C, 'get_cash_reconciliation_preview', {
  p_shop_id: A, p_business_date: today, p_account_id: cashA,
});
const b = preview.breakdown;
ok('preview opening/sale/online/expense/customer cash detail',
  b.openingBalance === 10000 && b.cashSales === 9150 && b.splitCashSales === 500
  && b.onlineSalesInfo === 3700 && b.cashExpenses === 700
  && b.customerCashOut === 2000 && b.creditCashReceived === 1800);
ok('expected closing = opening + sale - expense - customer cash',
  b.expectedClosing === 18750, JSON.stringify(b));

// Submit short without reason blocked; with reason posts adjustment.
await expectError('difference without reason blocked', () =>
  call(C, 'submit_cash_reconciliation', {
    p_id: 'recon-1', p_shop_id: A, p_business_date: today,
    p_account_id: cashA, p_counted_closing: 18700,
  }), /reason/i);
const sub1 = await call(C, 'submit_cash_reconciliation', {
  p_id: 'recon-1', p_shop_id: A, p_business_date: today,
  p_account_id: cashA, p_counted_closing: 18700,
  p_denominations: { '5000': 3, '1000': 3, '500': 1, '100': 2 },
  p_reason: 'Rs 50 change extra',
});
ok('submit with short difference', sub1.status === 'applied'
  && Number(sub1.reconciliation.difference) === -50);
ok('Shop Cash equals counted cash', (await balance(cashA)) === 18700);
const shortage = await q1(
  `select amount::float8 as a, "paidFromAccountId" as paid, category
     from public.expenses where "cashReconciliationId" = 'recon-1'`);
ok('shortage is non-cash P&L expense (no double count)',
  shortage && shortage.a === 50 && shortage.paid === null
  && shortage.category === 'Cash Shortage');
const dup = await call(C, 'submit_cash_reconciliation', {
  p_id: 'recon-1', p_shop_id: A, p_business_date: today,
  p_account_id: cashA, p_counted_closing: 18700, p_reason: 'Rs 50 change extra',
});
ok('duplicate submit no double adjustment', dup.status === 'duplicate'
  && (await balance(cashA)) === 18700);

// Edit before approval: excess 50.
const sub2 = await call(C, 'submit_cash_reconciliation', {
  p_id: 'recon-1', p_shop_id: A, p_business_date: today,
  p_account_id: cashA, p_counted_closing: 18800, p_reason: 'found note',
});
ok('edit resubmits with excess difference', Number(sub2.reconciliation.difference) === 50
  && (await balance(cashA)) === 18800);
ok('shortage expense removed on excess edit',
  (await q(`select 1 from public.expenses where "cashReconciliationId" = 'recon-1'`)).length === 0);

// Approve locks edits; reverse restores expected; resubmit exact.
await expectError('cashier cannot approve', () =>
  call(C, 'approve_cash_reconciliation', { p_id: 'recon-1', p_shop_id: A }), /admin/i);
const approved = await call(A, 'approve_cash_reconciliation', { p_id: 'recon-1', p_shop_id: A });
ok('admin approves', approved.status === 'applied');
await expectError('approved day cannot be edited', () =>
  call(C, 'submit_cash_reconciliation', {
    p_id: 'recon-1', p_shop_id: A, p_business_date: today,
    p_account_id: cashA, p_counted_closing: 18900, p_reason: 'x',
  }), /approved/i);
const reversed = await call(A, 'reverse_cash_reconciliation', {
  p_id: 'recon-1', p_shop_id: A, p_reason: 'wrong count',
});
ok('admin reverse restores expected cash', reversed.status === 'applied'
  && (await balance(cashA)) === 18750);
const sub3 = await call(C, 'submit_cash_reconciliation', {
  p_id: 'recon-2', p_shop_id: A, p_business_date: today,
  p_account_id: cashA, p_counted_closing: 18750,
});
ok('exact resubmit reconciles with no adjustment',
  Number(sub3.reconciliation.difference) === 0 && (await balance(cashA)) === 18750);

// Exchange guards.
await expectError('insufficient cash blocked', () =>
  call(C, 'create_customer_cash_exchange', {
    p_id: 'ex-big', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
    p_cash_account_id: cashA, p_online_account_id: onlineA,
    p_cash_amount: 999999, p_online_amount: 999999,
  }), /Not enough cash/i);
await expectError('receivable account cannot be online side', () =>
  call(C, 'create_customer_cash_exchange', {
    p_id: 'ex-asset', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
    p_cash_account_id: cashA, p_online_account_id: 'recon-receivable',
    p_cash_amount: 100, p_online_amount: 100,
  }), /not an Online account/i);
await expectError('other-shop private online blocked', () =>
  call(C, 'create_customer_cash_exchange', {
    p_id: 'ex-private', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
    p_cash_account_id: cashA, p_online_account_id: 'recon-shoponly-online',
    p_cash_amount: 100, p_online_amount: 100,
  }), /not shared/i);
await expectError('stranger blocked', () =>
  call(X, 'get_account_reconciliation_accounts', { p_shop_id: A }), /member/i);
await expectError('anon blocked', () =>
  call('', 'get_cash_reconciliation_preview', {
    p_shop_id: A, p_business_date: today, p_account_id: cashA,
  }), /member|permission|denied/i);

// Equal reverse-direction exchange: no fee, no expense.
const ex2 = await call(C, 'create_customer_cash_exchange', {
  p_id: 'ex-2', p_shop_id: A, p_direction: 'receiveCashSendOnline',
  p_cash_account_id: cashA, p_online_account_id: onlineA,
  p_cash_amount: 1000, p_online_amount: 1000,
});
ok('equal exchange fee zero', Number(ex2.exchange.feeAmount) === 0);
ok('equal exchange moves cash/online only',
  (await balance(cashA)) === 19750 && (await balance(onlineA)) === 4000
  && (await q(`select 1 from public.expenses where "customerCashExchangeId" = 'ex-2'`)).length === 0);

// Fee shortfall expense + admin reverse/delete.
const ex3 = await call(C, 'create_customer_cash_exchange', {
  p_id: 'ex-3', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cashA, p_online_account_id: onlineA,
  p_cash_amount: 1000, p_online_amount: 980,
});
ok('fee shortfall -20', Number(ex3.exchange.feeAmount) === -20);
const feeExp = await q1(
  `select amount::float8 as a, category from public.expenses
    where "customerCashExchangeId" = 'ex-3'`);
ok('fee shortfall expense row', feeExp && feeExp.a === 20
  && feeExp.category === 'Cash Exchange Fee');
await expectError('cashier cannot reverse exchange', () =>
  call(C, 'reverse_customer_cash_exchange', { p_id: 'ex-3', p_shop_id: A }), /admin/i);
const ex3Rev = await call(A, 'reverse_customer_cash_exchange', {
  p_id: 'ex-3', p_shop_id: A, p_reason: 'mistake',
});
ok('admin reverse exchange restores balances + removes fee expense',
  ex3Rev.status === 'applied' && (await balance(cashA)) === 19750
  && (await balance(onlineA)) === 4000
  && (await q(`select 1 from public.expenses where "customerCashExchangeId" = 'ex-3'`)).length === 0);
const ex2Del = await call(A, 'delete_customer_cash_exchange', {
  p_id: 'ex-2', p_shop_id: A, p_reason: 'test cleanup',
});
ok('admin delete exchange reverses money', ex2Del.status === 'applied'
  && (await balance(cashA)) === 18750 && (await balance(onlineA)) === 5000);
const reconDel = await call(A, 'delete_cash_reconciliation', {
  p_id: 'recon-2', p_shop_id: A, p_reason: 'test cleanup',
});
ok('admin delete reconciliation', reconDel.status === 'applied'
  && (await q(`select 1 from public.cash_reconciliations where id = 'recon-2'`)).length === 0);

done();
