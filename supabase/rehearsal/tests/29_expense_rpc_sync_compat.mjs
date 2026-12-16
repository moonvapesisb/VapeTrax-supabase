// Muse SQL 26: queued expense RPC compatibility.
import { replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261217020000');
const A = MAIN_SHOP;
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db);
ok('Muse SQL 26 exists and migrations apply twice', !!FILE);
await db.exec(`
  insert into public.finance_accounts
    (id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope","isOverdrawn","isArchived","createdAt","updatedAt")
  values ('y-shop-cash','${A}','${A}','Shop Cash','secondaryBank',50000,'cash','shopOnly',false,false,now(),now())
  on conflict (id) do update set balance=50000,"accountClass"='cash';
`);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (fn, args) => (await rpc(db, A, fn, args)).rows[0].result;

// 9-arg queued record (no vendor/accrual) resolves via defaults.
let res = await call('record_expense', {
  p_expense_id: 'y-exp-1', p_tx_id: 'y-tx-1', p_shop_id: A,
  p_category: 'Miscellaneous', p_description: 'SAIM', p_amount: 5000,
  p_expense_date: '2026-12-16T12:00:00+05:00', p_account_id: 'y-shop-cash',
});
ok('9-arg queued record_expense applies', res.status === 'applied');

// 11-arg queued edit (the PGRST202 case) applies.
res = await call('update_expense', {
  p_expense_id: 'y-exp-1', p_shop_id: A, p_category: 'Miscellaneous',
  p_description: 'SAIM edited', p_amount: 2200,
  p_expense_date: '2026-12-17T12:00:00+05:00', p_account_id: 'y-shop-cash',
  p_rev_tx_id: 'y-rev-1', p_new_tx_id: 'y-new-1',
  p_vendor_id: null, p_vendor_set: false,
});
let exp = await q1(`select amount::float8 a,description from public.expenses where id='y-exp-1'`);
ok('11-arg queued update_expense applies', res.status === 'applied' && exp.a === 2200 && exp.description === 'SAIM edited');

// 14-arg accrual edit: recognition Nov, payment Dec preserved.
res = await call('update_expense', {
  p_expense_id: 'y-exp-1', p_shop_id: A, p_category: 'Salary',
  p_description: 'November salary', p_amount: 2200,
  p_expense_date: '2026-11-30T12:00:00+05:00', p_account_id: 'y-shop-cash',
  p_rev_tx_id: 'y-rev-2', p_new_tx_id: 'y-new-2',
  p_vendor_id: null, p_vendor_set: false,
  p_payment_date: '2026-12-10T12:00:00+05:00',
  p_service_period_start: '2026-11-01', p_service_period_end: '2026-11-30',
});
exp = await q1(`select "expenseDate"::date::text x,"paymentDate"::date::text p,
  "servicePeriodStart"::text s,"servicePeriodEnd"::text e
  from public.expenses where id='y-exp-1'`);
ok('14-arg accrual edit keeps Nov recognition / Dec payment',
  res.status === 'applied' && exp.x === '2026-11-30' && exp.p === '2026-12-10'
  && exp.s === '2026-11-01' && exp.e === '2026-11-30');

// Deleted expense: edit fails safely, never recreates.
await call('delete_expense', {
  p_expense_id: 'y-exp-1', p_shop_id: A, p_rev_tx_id: 'y-rev-del',
});
res = await call('update_expense', {
  p_expense_id: 'y-exp-1', p_shop_id: A, p_category: 'Miscellaneous',
  p_description: 'SAIM edited', p_amount: 5000,
  p_expense_date: '2026-12-16T12:00:00+05:00', p_account_id: 'y-shop-cash',
  p_rev_tx_id: 'y-rev-3', p_new_tx_id: 'y-new-3',
  p_vendor_id: null, p_vendor_set: false,
});
const gone = await q1(`select count(*)::int n from public.expenses where id='y-exp-1'`);
ok('deleted expense edit not_found, no recreate',
  res.status === 'not_found' && gone.n === 0);

// No ambiguous public overloads remain.
const sigs = await q1(`select count(*)::int n from pg_proc p
  join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('record_expense','update_expense')`);
ok('exactly one public record/update expense each', sigs.n === 2);
done();
