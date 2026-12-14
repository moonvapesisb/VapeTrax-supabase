// Muse SQL 13: owner/admin-only finance accounts.
// Askari/Askeri accounts backfill to adminOnly; cashiers cannot see or use
// them anywhere. Muse SQL 17 then tags the Askari pair as one bank
// group (total in Hostelcity = shop B here): Barakahu (shop A) sees
// only its own share, never the Hostelcity share or its total.
import {
  replica, migrate, migrationFiles, rpc, asUser, read, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212130000');
const FILE17 = migrationFiles().find(m => m.version === '20261213210000');
const A = MAIN_SHOP;
const B = '55555555-5555-4555-8555-555555555555'; // linked shop admin
const C = '66666666-6666-4666-8666-666666666666'; // cashier A
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212130000_muse_admin_only_finance_accounts.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values
          ('${B}', 'owner-b@example.invalid'),
          ('${C}', 'cashier-a@example.invalid');
        insert into public.profiles (id, username, role, "shopId") values
          ('${B}', 'ownerB', 'admin', '${B}'),
          ('${C}', 'cashierA', 'cashier', '${A}');
        update public.settings set "shopName" = 'Moon Vapes Barakahu'
         where "shopId" = '${A}';
        insert into public.settings ("shopId", "shopName")
          values ('${B}', 'Moon Vapes Hostel City');
        insert into public.shop_links ("shopA", "shopB") values
          (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid));
        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, "bankName", balance,
           "isOverdrawn", "isArchived", "accountClass", "shareScope",
           "createdAt", "updatedAt")
        values
          ('askari-a', '${A}', '${A}', 'Askari Bank Barakahu', 'secondaryBank',
           'Askari Bank', 200, false, false, 'online', 'shopOnly', now(), now()),
          ('askari-b', '${B}', '${B}', 'Askari Bank Hostelcity', 'secondaryBank',
           'Askari Bank', 4150, false, false, 'online', 'sharedLinked', now(), now()),
          ('askeri-a', '${A}', '${A}', 'Owner Bank', 'secondaryBank',
           'Askeri', 700, false, false, 'online', 'shopOnly', now(), now()),
          ('easy-b', '${B}', '${B}', 'Talha Shop Online', 'secondaryBank',
           'Easypaisa', 3350, false, false, 'online', 'sharedLinked', now(), now()),
          ('easy-a', '${A}', '${A}', 'Shop Easypaisa', 'secondaryBank',
           'Easypaisa', 400, false, false, 'online', 'shopOnly', now(), now());
      `);
    },
  },
});

ok('Muse SQL 13 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const scope = async id => (await q1(
  'select "accessScope" as s from public.finance_accounts where id = $1', [id])).s;
const balance = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);
const cashA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [A])).id;
const onlineA = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [A])).id;
await db.exec(`update public.finance_accounts set balance = 10000 where id = '${cashA}';
               update public.finance_accounts set balance = 400 where id = '${onlineA}';`);

// Backfill.
ok('Askari own + shared backfilled adminOnly',
  (await scope('askari-a')) === 'adminOnly' && (await scope('askari-b')) === 'adminOnly');
ok('Askeri bankName backfilled adminOnly', (await scope('askeri-a')) === 'adminOnly');
ok('non-Askari accounts allStaff',
  (await scope('easy-a')) === 'allStaff' && (await scope('easy-b')) === 'allStaff');
ok('system Shop Cash / Primary Online allStaff',
  (await scope(cashA)) === 'allStaff' && (await scope(onlineA)) === 'allStaff');
ok('balances unchanged by backfill',
  (await balance('askari-a')) === 200 && (await balance('askari-b')) === 4150);

// Muse SQL 17 bank group: both shares tagged, total shop is B
// (Hostelcity), and the formerly sharedLinked Hostelcity share is
// forced shopOnly so Barakahu cannot see it anywhere.
const groupRow = async id => q1(
  `select "bankGroupKey" as k, "bankGroupTotalShopId" as total_shop,
          "shareScope" as share, "accountClass" as cls
     from public.finance_accounts where id = $1`, [id]);
ok('Askari pair tagged bank group with total in Hostelcity (SQL 17)',
  (await groupRow('askari-a')).k === 'askari'
  && (await groupRow('askari-a')).total_shop === B
  && (await groupRow('askari-b')).k === 'askari'
  && (await groupRow('askari-b')).total_shop === B
  && (await groupRow('askari-b')).share === 'shopOnly'
  && (await groupRow('askari-b')).cls === 'online');
// A bank-group share cannot be made all-staff or re-shared (SQL 17
// lock replaces the old SQL 13 admin-choice behaviour for Askari).
await expectError('bank-group share cannot become allStaff',
  () => call(A, 'update_finance_account_v3', {
    p_id: 'askari-a', p_name: 'Askari Bank Barakahu', p_access_scope: 'allStaff',
  }), /bank-group share/);
await expectError('bank-group share cannot be re-shared',
  () => call(B, 'update_finance_account_v3', {
    p_id: 'askari-b', p_name: 'Askari Bank Hostelcity', p_share_scope: 'sharedLinked',
  }), /bank-group share/);
// Rerunning SQL 13 alone would downgrade the SQL 17 group definitions
// (RERUN_UNSAFE on live); restore them and confirm tagging survives.
await db.exec(read(FILE.path));
await db.exec(read(FILE17.path));
ok('rerunning SQL 13 + SQL 17 keeps Askari adminOnly and tagged',
  (await scope('askari-a')) === 'adminOnly'
  && (await groupRow('askari-a')).k === 'askari'
  && (await groupRow('askari-b')).share === 'shopOnly');
await expectError('system account cannot become adminOnly',
  () => call(A, 'update_finance_account_v3', {
    p_id: onlineA, p_name: 'Primary Online', p_access_scope: 'adminOnly',
  }), /must stay available to cashiers/);

// Cashier RLS list: Shop Cash only; admin sees own + shared.
const cashierRows = (await asUser(db, C,
  'select id from public.finance_accounts order by id')).rows.map(r => r.id);
ok('cashier RLS account list is Shop Cash only',
  cashierRows.length === 1 && cashierRows[0] === cashA);
const adminRows = (await asUser(db, A,
  'select id from public.finance_accounts order by id')).rows.map(r => r.id);
ok('Barakahu admin RLS sees own Askari share, not Hostelcity share',
  adminRows.includes('askari-a') && !adminRows.includes('askari-b'));

// Account Reconciliation list.
const cashierList = await call(C, 'get_account_reconciliation_accounts', { p_shop_id: A });
const cashierOnline = cashierList.onlineAccounts.map(a => a.id);
ok('cashier recon list excludes own + shared Askari, keeps Primary/allStaff',
  !cashierOnline.includes('askari-a') && !cashierOnline.includes('askari-b')
  && !cashierOnline.includes('askeri-a')
  && cashierOnline.includes(onlineA) && cashierOnline.includes('easy-a')
  && cashierOnline.includes('easy-b'));
ok('cashier recon list hides account numbers',
  cashierList.onlineAccounts.every(a => a.accountNumber == null));
const adminList = await call(A, 'get_account_reconciliation_accounts', { p_shop_id: A });
ok('Barakahu admin recon list has own Askari share only, with group fields',
  adminList.onlineAccounts.some(a => a.id === 'askari-a' && a.accessScope === 'adminOnly'
    && a.bankGroupKey === 'askari' && a.bankGroupTotalShopId === B)
  && !adminList.onlineAccounts.some(a => a.id === 'askari-b'));

// Cashier exchange: adminOnly blocked (own + shared), allStaff succeeds.
await expectError('cashier exchange to own Askari blocked',
  () => call(C, 'create_customer_cash_exchange', {
    p_id: 'ex-askari-own', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
    p_cash_account_id: cashA, p_online_account_id: 'askari-a',
    p_cash_amount: 100, p_online_amount: 100,
  }), /owner\/admin only/);
await expectError('cashier exchange to shared Askari blocked',
  () => call(C, 'create_customer_cash_exchange', {
    p_id: 'ex-askari-shared', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
    p_cash_account_id: cashA, p_online_account_id: 'askari-b',
    p_cash_amount: 100, p_online_amount: 100,
  }), /owner\/admin only/);
const exOk = await call(C, 'create_customer_cash_exchange', {
  p_id: 'ex-easy', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cashA, p_online_account_id: 'easy-b',
  p_cash_amount: 100, p_online_amount: 100,
});
ok('cashier exchange to allStaff shared online succeeds',
  exOk.status === 'applied' && (await balance('easy-b')) === 3450);

// Cashier transfer/payout to adminOnly blocked; admin succeeds.
await expectError('cashier transfer to Askari blocked',
  () => call(C, 'transfer_funds', {
    p_transfer_id: 'tr-c-askari', p_out_tx_id: 'tr-c-askari:out',
    p_in_tx_id: 'tr-c-askari:in', p_shop_id: A,
    p_from_account_id: cashA, p_to_account_id: 'askari-a', p_amount: 50,
  }), /owner\/admin only|Shop Cash|Only the shop admin/);
await expectError('cashier payout from Askari blocked',
  () => call(C, 'record_payout', {
    p_id: 'pay-c-askari', p_shop_id: A, p_account_id: 'askari-a',
    p_amount: 50, p_paid_to: 'Owner', p_category: 'ownerWithdrawal',
  }), /owner\/admin only|Shop Cash|Only the shop admin/);
const exAdmin = await call(A, 'create_customer_cash_exchange', {
  p_id: 'ex-admin-askari', p_shop_id: A, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cashA, p_online_account_id: 'askari-a',
  p_cash_amount: 100, p_online_amount: 100,
});
ok('admin exchange to Askari succeeds',
  exAdmin.status === 'applied' && (await balance('askari-a')) === 300);

// Historical exchange rows: cashier RLS hides adminOnly exchange, admin sees.
const cashierEx = (await asUser(db, C,
  'select id from public.customer_cash_exchanges order by id')).rows.map(r => r.id);
ok('cashier history hides Askari exchange, sees allStaff exchange',
  cashierEx.includes('ex-easy') && !cashierEx.includes('ex-admin-askari'));
const adminEx = (await asUser(db, A,
  'select id from public.customer_cash_exchanges order by id')).rows.map(r => r.id);
ok('admin history sees Askari exchange', adminEx.includes('ex-admin-askari'));

// Linked summary: Barakahu (non-host) must not see the Hostelcity
// share row or its amount in the branch total; Hostelcity (host) sees
// the Barakahu share so it can derive the Askari total. Cashier blocked.
const linked = await call(A, 'get_linked_shops_finance_summary', {});
const branchB = (linked.branches || linked.shops || linked).find?.(s => s.shopId === B)
  || (Array.isArray(linked) ? linked.find(s => s.shopId === B) : null);
ok('Barakahu linked summary excludes Hostelcity Askari share',
  !!branchB && !branchB.accounts.some(a => a.id === 'askari-b'));
const expectedBranchB = Number((await q1(
  `select coalesce(sum(balance), 0)::float8 as t from public.finance_accounts
    where "ownerShopId" = $1 and not "isArchived"
      and "accountClass" in ('cash', 'online') and id <> 'askari-b'`, [B])).t);
ok('Barakahu linked cash+online total excludes Hostelcity share (no leak by subtraction)',
  Number(branchB.cashOnlineTotal) === expectedBranchB,
  `${branchB.cashOnlineTotal} vs ${expectedBranchB}`);
const linkedHost = await call(B, 'get_linked_shops_finance_summary', {});
const branchA = linkedHost.find(s => s.shopId === A);
ok('Hostelcity linked summary shows Barakahu share with group fields',
  !!branchA && branchA.accounts.some(a => a.id === 'askari-a'
    && a.accessScope === 'adminOnly' && a.bankGroupKey === 'askari'
    && a.bankGroupTotalShopId === B));
await expectError('cashier linked summary blocked',
  () => call(C, 'get_linked_shops_finance_summary', {}), /admin/i);

// Create v3 / v2 inference + update preserve.
await call(A, 'create_finance_account_v3', {
  p_id: 'owner-wallet', p_shop_id: A, p_name: 'Owner Wallet',
  p_type: 'secondaryBank', p_opening_balance: 0,
  p_account_class: 'online', p_share_scope: 'shopOnly', p_access_scope: 'adminOnly',
});
ok('create v3 adminOnly stored', (await scope('owner-wallet')) === 'adminOnly');
await call(A, 'create_finance_account_v2', {
  p_id: 'askari-new', p_shop_id: A, p_name: 'Askari Bank New',
  p_type: 'secondaryBank', p_opening_balance: 0,
  p_account_class: 'online', p_share_scope: 'shopOnly',
});
ok('old v2 create of Askari defaults adminOnly', (await scope('askari-new')) === 'adminOnly');
await call(A, 'update_finance_account_v2', {
  p_id: 'askari-new', p_name: 'Askari Bank New',
});
ok('old v2 update preserves adminOnly', (await scope('askari-new')) === 'adminOnly');

done('admin-only finance accounts');
