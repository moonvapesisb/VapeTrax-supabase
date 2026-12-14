// Muse SQL 20: Receivable Received + non-cash Loan<->Receivable correction.
// Scenario mirrors Hostelcity Rs 3,000 "Hostelcity loan Receivaed".
import {
  replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261214140000');
const A = MAIN_SHOP;
const C = '99999999-9999-4999-8999-999999999999';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261214140000_muse_receivable_received_reclass.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id,email) values ('${C}','cashier-reclass@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id,username,role,"shopId")
        values ('${C}','cashierReclass','cashier','${A}')
        on conflict (id) do update set role='cashier',"shopId"='${A}';
      `);
    },
  },
});

ok('Muse SQL 20 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const onlineId = (await q1(
  `select id from public.finance_accounts where "ownerShopId"=$1 and type='primaryOnline'`, [A])).id;
const balance = async (id) => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id=$1', [id])).b);
const txCount = async () => Number((await q1(
  `select count(*)::int as n from public.finance_transactions where "shopId"=$1`, [A])).n);

// Rs 3,000 received into online, wrongly entered as Loan Received.
const before = await balance(onlineId);
const fund = await call(A, 'create_fund_addition', {
  p_id: 'fund-3000', p_shop_id: A, p_account_id: onlineId, p_amount: 3000,
  p_source_type: 'loanReceived', p_source_name: 'Hostelcity loan Receivaed',
  p_occurred_at: new Date().toISOString(),
});
ok('loan entry applied, balance +3000', fund.status === 'applied' && (await balance(onlineId)) === before + 3000);
const txBefore = await txCount();
const balBefore = await balance(onlineId);

// Cashier cannot correct; reason required.
await expectError('cashier correction blocked', () => call(C, 'reclassify_fund_addition', {
  p_id: 'reclass-c', p_shop_id: A, p_fund_addition_id: 'fund-3000',
  p_new_source_type: 'receivableReceived', p_reason: 'x',
}), /admin/);
await expectError('reason required', () => call(A, 'reclassify_fund_addition', {
  p_id: 'reclass-noreason', p_shop_id: A, p_fund_addition_id: 'fund-3000',
  p_new_source_type: 'receivableReceived', p_reason: ' ',
}), /reason/i);

// Correct to receivable: no tx, balance identical.
const fixed = await call(A, 'reclassify_fund_addition', {
  p_id: 'reclass-3000', p_shop_id: A, p_fund_addition_id: 'fund-3000',
  p_new_source_type: 'receivableReceived',
  p_reason: 'This was a receivable received yesterday, not a loan',
  p_receivable_type: 'other', p_counterparty_name: 'Hostelcity loan Receivaed',
});
ok('correction applied with cashEffect 0', fixed.status === 'applied' && Number(fixed.cashEffect) === 0);
ok('bank/online balance unchanged', (await balance(onlineId)) === balBefore
  && Number(fixed.accountBalanceBefore) === Number(fixed.accountBalanceAfter));
ok('no new finance transaction', (await txCount()) === txBefore);
const row = await q1(`select "sourceType" as st from public.fund_additions where id='fund-3000'`);
ok('source now receivableReceived', row.st === 'receivableReceived');
const leg = await q1(
  `select category, description, amount::float8 as amount, direction
     from public.finance_transactions
    where "referenceType"='fundAddition' and "referenceId"='fund-3000' and direction='in'`);
ok('leg relabelled in place, amount/direction same',
  leg.category === 'Receivable Received' && /Receivable Received/.test(leg.description)
  && leg.amount === 3000 && leg.direction === 'in');
const audit = await q1(
  `select "fromSourceType" as f, "toSourceType" as t, status
     from public.fund_addition_reclassifications where id='reclass-3000'`);
ok('audit row posted loan->receivable',
  audit.f === 'loanReceived' && audit.t === 'receivableReceived' && audit.status === 'posted');

// Idempotent duplicate + cashier history hidden.
const dup = await call(A, 'reclassify_fund_addition', {
  p_id: 'reclass-3000', p_shop_id: A, p_fund_addition_id: 'fund-3000',
  p_new_source_type: 'receivableReceived', p_reason: 'again',
});
ok('duplicate correction idempotent', dup.status === 'duplicate' && (await txCount()) === txBefore);
const cashierRows = (await asUser(db, C, 'select id from public.fund_addition_reclassifications')).rows;
ok('cashier correction history hidden', cashierRows.length === 0);

// Future Add Funds can use receivableReceived directly.
const direct = await call(A, 'create_fund_addition', {
  p_id: 'fund-recv-direct', p_shop_id: A, p_account_id: onlineId, p_amount: 500,
  p_source_type: 'receivableReceived', p_source_name: 'Customer X',
  p_occurred_at: new Date().toISOString(),
});
ok('direct receivableReceived Add Funds applied', direct.status === 'applied');
await expectError('receivable without source name blocked', () => call(A, 'create_fund_addition', {
  p_id: 'fund-recv-bad', p_shop_id: A, p_account_id: onlineId, p_amount: 100,
  p_source_type: 'receivableReceived',
}), /Source name/);

// Reverse correction restores loan, still no cash movement.
const bal2 = await balance(onlineId);
const tx2 = await txCount();
const undone = await call(A, 'reverse_fund_reclassification', {
  p_id: 'reclass-3000', p_shop_id: A, p_reason: 'undo test',
});
ok('reverse correction applied, cash unchanged',
  undone.status === 'applied' && (await balance(onlineId)) === bal2 && (await txCount()) === tx2);
const row2 = await q1(`select "sourceType" as st from public.fund_additions where id='fund-3000'`);
ok('source restored to loanReceived', row2.st === 'loanReceived');

done();
