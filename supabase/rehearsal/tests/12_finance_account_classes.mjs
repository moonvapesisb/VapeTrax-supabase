// Muse SQL 9: finance account classification + sharing scope.
import {
  replica, migrate, migrationFiles, asUser, rpc, read, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212090000');
const FILE17 = migrationFiles().find(m => m.version === '20261213210000');
const A = MAIN_SHOP;
const B = '33333333-3333-4333-8333-333333333333';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212090000_muse_finance_account_classes.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values ('${B}', 'classes-b@example.invalid');
        insert into public.profiles (id, username, role, "shopId")
          values ('${B}', 'Classes B', 'admin', '${B}');
        update public.settings set "shopName" = 'Moon Vapes Hostel City'
         where "shopId" = '${A}';
        insert into public.settings ("shopId", "shopName") values ('${B}', 'Moon Vapes Barakahu');
        insert into public.shop_links ("shopA", "shopB")
          values (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid));
        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt")
        values
          ('class-recv-a', '${A}', '${A}', 'Barakahu Receivable', 'secondaryBank', 121600, false, false, now(), now()),
          ('class-askari-a', '${A}', '${A}', 'Askari Bank Hostelcity', 'secondaryBank', 4150, false, false, now(), now()),
          ('class-payable-b', '${B}', '${B}', 'Hostelcity Payable', 'secondaryBank', -121600, true, false, now(), now()),
          ('class-askari-b', '${B}', '${B}', 'Askari Bank Barakahu', 'secondaryBank', 0, false, false, now(), now());
      `);
    },
  },
});

ok('Muse SQL 9 exists and all migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const acct = id => q1(
  `select id, name, type, "accountClass", "shareScope", balance::float8 as balance,
          "bankGroupKey", "bankGroupTotalShopId"
     from public.finance_accounts where id = $1`, [id],
);
const sysAcct = (shop, type) => q1(
  `select id, name, type, "accountClass", "shareScope", balance::float8 as balance
     from public.finance_accounts
    where "ownerShopId" = $1 and type = $2 and not "isArchived"`, [shop, type],
);

const recv = await acct('class-recv-a');
const askari = await acct('class-askari-a');
const payable = await acct('class-payable-b');
ok('backfill receivable as otherCurrentAsset/shopOnly',
  recv.accountClass === 'otherCurrentAsset' && recv.shareScope === 'shopOnly');
ok('backfill payable as currentLiability/shopOnly with negative owed balance',
  payable.accountClass === 'currentLiability' && payable.shareScope === 'shopOnly' && payable.balance === -121600);
// Muse SQL 17: the Askari pair forms one bank group (total in
// Hostelcity), so both shares are forced online/shopOnly/adminOnly
// instead of the SQL 9 sharedLinked backfill.
ok('Askari shares tagged bank group, forced online/shopOnly (SQL 17)',
  askari.accountClass === 'online' && askari.shareScope === 'shopOnly'
  && askari.bankGroupKey === 'askari' && askari.bankGroupTotalShopId === A
  && (await acct('class-askari-b')).bankGroupKey === 'askari'
  && (await acct('class-askari-b')).bankGroupTotalShopId === A
  && (await acct('class-askari-b')).shareScope === 'shopOnly');
ok('system accounts fixed cash/online shopOnly',
  (await sysAcct(A, 'shopCash')).accountClass === 'cash'
  && (await sysAcct(A, 'shopCash')).shareScope === 'shopOnly'
  && (await sysAcct(A, 'primaryOnline')).accountClass === 'online'
  && (await sysAcct(A, 'primaryOnline')).shareScope === 'shopOnly');

// Admin can edit Askari to shop-only; rerunning SQL 9 must not overwrite it.
await call(A, 'update_finance_account_v2', {
  p_id: 'class-askari-a', p_name: 'Askari Bank Hostelcity',
  p_account_class: 'online', p_share_scope: 'shopOnly',
});
await db.exec(read(FILE.path));
ok('rerun does not overwrite admin class/scope edits',
  (await acct('class-askari-a')).shareScope === 'shopOnly');
// SQL 9 alone downgrades later summary/guard definitions (RERUN_UNSAFE
// on live); restore the Muse SQL 17 bank-group versions for the rest
// of this test.
await db.exec(read(FILE17.path));
ok('rerunning SQL 17 after SQL 9 keeps the Askari bank group tagged',
  (await acct('class-askari-a')).bankGroupKey === 'askari'
  && (await acct('class-askari-a')).shareScope === 'shopOnly');

await expectError('system account class/scope cannot be changed',
  async () => call(A, 'update_finance_account_v2', {
    p_id: (await sysAcct(A, 'shopCash')).id, p_name: 'Shop Cash',
    p_account_class: 'online', p_share_scope: 'sharedLinked',
  }),
  /fixed/);
await expectError('nonzero liability cannot change class',
  () => call(B, 'update_finance_account_v2', {
    p_id: 'class-payable-b', p_name: 'Hostelcity Payable',
    p_account_class: 'online', p_share_scope: 'shopOnly',
  }),
  /Settle this account to zero/);

// Create defaults + explicit asset/liability/shared.
await call(A, 'create_finance_account', {
  p_id: 'class-default-a', p_shop_id: A, p_name: 'Default Online', p_type: 'secondaryBank',
});
ok('old create defaults online/shopOnly',
  (await acct('class-default-a')).accountClass === 'online'
  && (await acct('class-default-a')).shareScope === 'shopOnly');

await call(B, 'create_finance_account_v2', {
  p_id: 'class-liability-b', p_shop_id: B, p_name: 'Supplier Payable',
  p_type: 'secondaryBank', p_opening_balance: 5000, p_opening_tx_id: 'class-liability-open',
  p_account_class: 'currentLiability', p_share_scope: 'shopOnly',
});
ok('liability opening owed stored negative',
  (await acct('class-liability-b')).balance === -5000);

await call(B, 'create_finance_account_v2', {
  p_id: 'class-shared-b', p_shop_id: B, p_name: 'Shared Online B',
  p_type: 'secondaryBank', p_opening_balance: 700, p_opening_tx_id: 'class-shared-open',
  p_account_class: 'online', p_share_scope: 'sharedLinked',
});
await call(B, 'create_finance_account_v2', {
  p_id: 'class-asset-b', p_shop_id: B, p_name: 'Other Receivable B',
  p_type: 'secondaryBank', p_opening_balance: 900, p_opening_tx_id: 'class-asset-open',
  p_account_class: 'otherCurrentAsset', p_share_scope: 'shopOnly',
});

// RLS: A directly sees shared B only, not shop-only B asset/liability.
const visibleToA = (await asUser(db, A, `select id from public.finance_accounts`)).rows.map(r => r.id);
ok('linked admin directly sees sharedLinked only (not the other Askari share)',
  visibleToA.includes('class-shared-b')
  && !visibleToA.includes('class-asset-b')
  && !visibleToA.includes('class-payable-b')
  && !visibleToA.includes('class-askari-b'));

await expectError('linked admin cannot write shop-only other-shop account',
  async () => call(A, 'transfer_funds', {
    p_transfer_id: 'class-tr-bad', p_out_tx_id: 'class-tr-bad:out', p_in_tx_id: 'class-tr-bad:in',
    p_shop_id: A, p_from_account_id: (await sysAcct(A, 'shopCash')).id,
    p_to_account_id: 'class-payable-b', p_amount: 1,
  }),
  /not shared/);

// Shared account is writable by linked admin.
await call(A, 'record_payout', {
  p_id: 'class-shared-payout', p_shop_id: A, p_account_id: 'class-shared-b',
  p_amount: 200, p_paid_to: 'Vendor', p_category: 'supplierPayment',
});
ok('linked admin can payout shared online account', (await acct('class-shared-b')).balance === 500);

// Asset/liability cannot pay expenses or payouts.
await expectError('expense from other current asset blocked',
  () => call(B, 'record_expense', {
    p_expense_id: 'class-exp-bad', p_tx_id: 'class-exp-bad:tx', p_shop_id: B,
    p_category: 'Tea', p_description: 'Bad', p_amount: 10,
    p_expense_date: new Date().toISOString(), p_account_id: 'class-asset-b',
  }),
  /Cash or Online/);
await expectError('payout from current liability blocked',
  () => call(B, 'record_payout', {
    p_id: 'class-pay-bad', p_shop_id: B, p_account_id: 'class-liability-b',
    p_amount: 10, p_paid_to: 'Vendor', p_category: 'supplierPayment',
  }),
  /Cash or Online/);

// Paying own liability by transfer moves negative balance toward zero.
const cashB = (await sysAcct(B, 'shopCash')).id;
await call(B, 'record_opening_balance', {
  p_id: 'class-cash-b-open', p_shop_id: B, p_account_id: cashB, p_amount: 10000,
});
await call(B, 'transfer_funds', {
  p_transfer_id: 'class-pay-liability', p_out_tx_id: 'class-pay-liability:out',
  p_in_tx_id: 'class-pay-liability:in', p_shop_id: B,
  p_from_account_id: cashB, p_to_account_id: 'class-liability-b', p_amount: 2000,
});
ok('transfer to liability reduces amount owed',
  (await acct('class-liability-b')).balance === -3000
  && (await acct(cashB)).balance === 8000);

// Linked summary includes every B account and separated totals.
const summary = await call(A, 'get_linked_shops_finance_summary');
const branch = summary.find(s => s.shopId === B);
ok('linked summary returns accounts array with class/scope',
  !!branch && branch.accounts.some(a => a.id === 'class-payable-b'
    && a.accountClass === 'currentLiability' && a.shareScope === 'shopOnly'));
ok('host linked summary shows Barakahu Askari share with bank-group fields',
  branch.accounts.some(a => a.id === 'class-askari-b'
    && a.bankGroupKey === 'askari' && a.bankGroupTotalShopId === A));
ok('linked summary cash+online excludes asset/liability',
  branch.cashOnlineTotal === 8500
  && branch.otherCurrentAssetTotal === 900
  && branch.currentLiabilityTotal === 124600,
  JSON.stringify(branch));

done();
