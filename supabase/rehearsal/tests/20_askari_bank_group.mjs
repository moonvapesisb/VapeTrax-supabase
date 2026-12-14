// Muse SQL 17: Askari bank group (total in Hostelcity only).
// One Askari account, two shop shares. Barakahu sees only its own
// share (no Hostelcity row, total, selector or ledger entry);
// Hostelcity derives the total from its share + the Barakahu share in
// the linked summary. Debits are limited to the paying shop's own
// share; share-to-share rebalance transfers are the only cross-shop
// write. Cashiers see neither share.
import {
  replica, migrate, migrationFiles, rpc, asUser, read, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261213210000');
const H = MAIN_SHOP; // Hostelcity (bank-group total shop)
const B = '77777777-7777-4777-8777-777777777777'; // Barakahu admin
const CH = '88888888-8888-4888-8888-888888888888'; // cashier Hostelcity
const CB = '99999999-9999-4999-8999-999999999999'; // cashier Barakahu
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261213210000_muse_askari_bank_group.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values
          ('${B}', 'barakahu20@example.invalid'),
          ('${CH}', 'cashier-h20@example.invalid'),
          ('${CB}', 'cashier-b20@example.invalid');
        insert into public.profiles (id, username, role, "shopId") values
          ('${B}', 'ownerBarakahu20', 'admin', '${B}'),
          ('${CH}', 'cashierH20', 'cashier', '${H}'),
          ('${CB}', 'cashierB20', 'cashier', '${B}');
        update public.settings set "shopName" = 'Moon Vapes Hostel City'
         where "shopId" = '${H}';
        insert into public.settings ("shopId", "shopName")
          values ('${B}', 'Moon Vapes Barakahu');
        insert into public.shop_links ("shopA", "shopB") values
          (least('${H}'::uuid, '${B}'::uuid), greatest('${H}'::uuid, '${B}'::uuid));
        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, "bankName", balance,
           "isOverdrawn", "isArchived", "accountClass", "shareScope",
           "accessScope", "createdAt", "updatedAt")
        values
          ('askari-host', '${H}', '${H}', 'Askari Bank Hostelcity', 'secondaryBank',
           'Askari Bank', 0, false, false, 'online', 'sharedLinked', 'adminOnly', now(), now()),
          ('askari-barak', '${B}', '${B}', 'Askari Bank Barakahu', 'secondaryBank',
           'Askari Bank', 0, false, false, 'online', 'shopOnly', 'adminOnly', now(), now()),
          ('easy-barak', '${B}', '${B}', 'Talha Shop Online', 'secondaryBank',
           'Easypaisa', 3350, false, false, 'online', 'sharedLinked', 'allStaff', now(), now());
        insert into public.finance_transactions
          (id, "shopId", "ownerShopId", "accountId", type, direction, amount,
           description, "referenceId", "referenceType",
           "occurredAt", "createdAt", "updatedAt")
        values
          ('askari-host:opening', '${H}', '${H}', 'askari-host', 'opening', 'in', 4150,
           'Opening balance: Askari Bank Hostelcity', 'askari-host', 'opening',
           now(), now(), now()),
          ('askari-barak:opening', '${B}', '${B}', 'askari-barak', 'opening', 'in', 200,
           'Opening balance: Askari Bank Barakahu', 'askari-barak', 'opening',
           now(), now(), now());
      `);
    },
  },
});

ok('Muse SQL 17 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const balance = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);
const acct = id => q1(
  `select name, "accountClass" as cls, "shareScope" as share,
          "accessScope" as access, "bankGroupKey" as grp,
          "bankGroupTotalShopId" as total_shop
     from public.finance_accounts where id = $1`, [id]);
const cashH = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [H])).id;
const onlineH = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [H])).id;
const cashB = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'shopCash'`, [B])).id;
const onlineB = (await q1(
  `select id from public.finance_accounts where "ownerShopId" = $1 and type = 'primaryOnline'`, [B])).id;
await db.exec(`update public.finance_accounts set balance = 20000 where id = '${cashH}';
               update public.finance_accounts set balance = 1000 where id = '${onlineH}';
               update public.finance_accounts set balance = 10000 where id = '${cashB}';
               update public.finance_accounts set balance = 400 where id = '${onlineB}';`);

// Backfill: tagged, forced shopOnly/adminOnly/online, balances untouched.
for (const [id, bal] of [['askari-host', 4150], ['askari-barak', 200]]) {
  const a = await acct(id);
  ok(`backfill tags ${id} bankGroupKey=askari, total in Hostelcity, forced online/shopOnly/adminOnly`,
    a.grp === 'askari' && a.total_shop === H && a.cls === 'online'
    && a.share === 'shopOnly' && a.access === 'adminOnly');
  ok(`backfill leaves ${id} balance unchanged`, (await balance(id)) === bal);
}
await db.exec(read(FILE.path));
ok('rerunning SQL 17 preserves tagging and balances',
  (await acct('askari-host')).grp === 'askari'
  && (await acct('askari-barak')).grp === 'askari'
  && (await balance('askari-host')) === 4150
  && (await balance('askari-barak')) === 200);

// Ambiguous single share raises; no pair at all is a no-op.
{
  const db2 = await replica({ fixtures: true });
  await migrate(db2, { passes: 1, through: '20261213200000' });
  await db2.exec(`
    insert into auth.users (id, email) values ('${B}', 'barakahu20b@example.invalid');
    insert into public.profiles (id, username, role, "shopId")
      values ('${B}', 'ownerBarakahu20b', 'admin', '${B}');
    update public.settings set "shopName" = 'Moon Vapes Hostel City'
     where "shopId" = '${H}';
    insert into public.settings ("shopId", "shopName")
      values ('${B}', 'Moon Vapes Barakahu');
    insert into public.shop_links ("shopA", "shopB") values
      (least('${H}'::uuid, '${B}'::uuid), greatest('${H}'::uuid, '${B}'::uuid));
    insert into public.finance_accounts
      (id, "shopId", "ownerShopId", name, type, "bankName", balance,
       "isOverdrawn", "isArchived", "accountClass", "shareScope",
       "accessScope", "createdAt", "updatedAt")
    values
      ('askari-lone', '${H}', '${H}', 'Askari Bank Hostelcity', 'secondaryBank',
       'Askari Bank', 4150, false, false, 'online', 'sharedLinked', 'adminOnly', now(), now());
  `);
  let err = null;
  try { await db2.exec(read(FILE.path)); } catch (e) { err = e; await db2.exec('rollback').catch(() => {}); }
  ok('single Askari share is ambiguous and raises',
    !!err && /exactly one Askari Bank Hostelcity/.test(err.message), err?.message);
  await db2.exec(`delete from public.finance_accounts where id = 'askari-lone'`);
  await db2.exec(read(FILE.path));
  const tagged = (await db2.query(
    `select count(*)::int as n from public.finance_accounts where "bankGroupKey" is not null`)).rows[0].n;
  ok('no Askari pair (fresh clone) is a no-op', tagged === 0);
  await db2.close();
}

// RLS: each admin sees only its own share row/ledger; cashiers neither.
const idsAs = async uid => (await asUser(db, uid,
  'select id from public.finance_accounts order by id')).rows.map(r => r.id);
const txAccountsAs = async uid => (await asUser(db, uid,
  'select distinct "accountId" as id from public.finance_transactions')).rows.map(r => r.id);
const rowsB = await idsAs(B);
ok('Barakahu admin RLS: own share only, no Hostelcity share',
  rowsB.includes('askari-barak') && !rowsB.includes('askari-host'));
const rowsH = await idsAs(H);
ok('Hostelcity admin RLS: own share only, Barakahu share not directly selectable',
  rowsH.includes('askari-host') && !rowsH.includes('askari-barak')
  && rowsH.includes('easy-barak'));
ok('Barakahu admin ledger RLS: no Hostelcity share transactions',
  !(await txAccountsAs(B)).includes('askari-host'));
ok('Hostelcity admin ledger RLS: no Barakahu share transactions',
  !(await txAccountsAs(H)).includes('askari-barak'));
for (const [uid, cash, label] of [[CH, cashH, 'Hostelcity cashier'], [CB, cashB, 'Barakahu cashier']]) {
  const rows = await idsAs(uid);
  ok(`${label} RLS: Shop Cash only, neither Askari share`,
    rows.length === 1 && rows[0] === cash);
  const txs = await txAccountsAs(uid);
  ok(`${label} ledger RLS: no Askari transactions`,
    !txs.includes('askari-host') && !txs.includes('askari-barak'));
}

// Linked summary: host sees Barakahu share; non-host branch excludes
// the host share from accounts AND cashOnlineTotal.
const branchFor = async (uid, shop) =>
  (await call(uid, 'get_linked_shops_finance_summary', {})).find(s => s.shopId === shop);
const sumCashOnline = async (shop, excludeId = null) => Number((await q1(
  `select coalesce(sum(balance), 0)::float8 as t from public.finance_accounts
    where "ownerShopId" = $1 and not "isArchived"
      and "accountClass" in ('cash', 'online')
      and ($2::text is null or id <> $2)`, [shop, excludeId])).t);
const hostBranch = await branchFor(H, B);
ok('Hostelcity summary branch includes Barakahu share with group fields',
  hostBranch.accounts.some(a => a.id === 'askari-barak'
    && a.bankGroupKey === 'askari' && a.bankGroupTotalShopId === H
    && a.accessScope === 'adminOnly' && Number(a.balance) === 200));
ok('Hostelcity summary branch cash+online includes Barakahu share once',
  Number(hostBranch.cashOnlineTotal) === await sumCashOnline(B),
  `${hostBranch.cashOnlineTotal} vs ${await sumCashOnline(B)}`);
const barakBranch = await branchFor(B, H);
ok('Barakahu summary branch excludes Hostelcity share row',
  !barakBranch.accounts.some(a => a.id === 'askari-host'));
ok('Barakahu summary cash+online excludes Hostelcity share (no leak by subtraction)',
  Number(barakBranch.cashOnlineTotal) === await sumCashOnline(H, 'askari-host'),
  `${barakBranch.cashOnlineTotal} vs ${await sumCashOnline(H, 'askari-host')}`);
await expectError('cashier linked summary blocked',
  () => call(CB, 'get_linked_shops_finance_summary', {}), /admin/i);

// Account Reconciliation lists, both directions + cashiers.
const recon = async (uid, shop) => call(uid, 'get_account_reconciliation_accounts', { p_shop_id: shop });
const reconH = await recon(H, H);
ok('Hostelcity recon list: own share with group fields, no Barakahu share',
  reconH.onlineAccounts.some(a => a.id === 'askari-host'
    && a.bankGroupKey === 'askari' && a.bankGroupTotalShopId === H)
  && !reconH.onlineAccounts.some(a => a.id === 'askari-barak'));
const reconB = await recon(B, B);
ok('Barakahu recon list: own share with group fields, no Hostelcity share',
  reconB.onlineAccounts.some(a => a.id === 'askari-barak'
    && a.bankGroupKey === 'askari' && a.bankGroupTotalShopId === H)
  && !reconB.onlineAccounts.some(a => a.id === 'askari-host'));
for (const [uid, shop, label] of [[CH, H, 'Hostelcity cashier'], [CB, B, 'Barakahu cashier']]) {
  const list = await recon(uid, shop);
  ok(`${label} recon list: neither Askari share`,
    !list.onlineAccounts.some(a => a.id.startsWith('askari-')));
}

// Write gate: the other shop's share is refused on every path.
const expense = (uid, shop, account, id) => call(uid, 'record_expense', {
  p_expense_id: id, p_tx_id: `${id}:tx`, p_shop_id: shop, p_category: 'Tea',
  p_description: 'Other share', p_amount: 10,
  p_expense_date: new Date().toISOString(), p_account_id: account,
});
await expectError('Barakahu expense from Hostelcity share refused',
  () => expense(B, B, 'askari-host', 'exp20-b-host'), /not shared|another shop/);
await expectError('Hostelcity expense from Barakahu share refused',
  () => expense(H, H, 'askari-barak', 'exp20-h-barak'), /not shared|another shop/);
const payout = (uid, shop, account, amount, id) => call(uid, 'record_payout', {
  p_id: id, p_shop_id: shop, p_account_id: account, p_amount: amount,
  p_paid_to: 'Vendor', p_category: 'supplierPayment',
});
await expectError('Barakahu payout from Hostelcity share refused',
  () => payout(B, B, 'askari-host', 10, 'pay20-b-host'), /not shared|another shop/);
await expectError('Hostelcity payout from Barakahu share refused',
  () => payout(H, H, 'askari-barak', 10, 'pay20-h-barak'), /not shared|another shop/);
const exchange = (uid, shop, cash, online, id) => call(uid, 'create_customer_cash_exchange', {
  p_id: id, p_shop_id: shop, p_direction: 'giveCashReceiveOnline',
  p_cash_account_id: cash, p_online_account_id: online,
  p_cash_amount: 10, p_online_amount: 10,
});
await expectError('Barakahu exchange into Hostelcity share refused',
  () => exchange(B, B, cashB, 'askari-host', 'ex20-b-host'), /not shared|owner\/admin only/);
await expectError('Hostelcity exchange into Barakahu share refused',
  () => exchange(H, H, cashH, 'askari-barak', 'ex20-h-barak'), /not shared|owner\/admin only/);
await expectError('Add Funds into other shop share refused',
  () => call(B, 'create_fund_addition', {
    p_id: 'fund20-b-host', p_shop_id: B, p_account_id: 'askari-host',
    p_amount: 10, p_source_type: 'ownerCapital',
    p_occurred_at: new Date().toISOString(),
  }), /own Cash\/Online/);

// Sale account choice onto the other shop's share is refused.
await db.exec(`
  insert into public.products
    (id, "shopId", name, category, "stockQuantity", "sellingPrice",
     "costPrice", "bottleSize", "pricePerMl", "unitCostPerMl")
  values
    ('dev20-h', '${H}', 'Device 20 H', 'device', 10, 1500, 1000, null, 0, 0),
    ('dev20-b', '${B}', 'Device 20 B', 'device', 10, 1500, 1000, null, 0, 0)
  on conflict (id) do nothing;`);
const saleOnto = (uid, shop, product, account, id) => {
  const items = [{
    productId: product, productName: 'Device 20', category: 'device',
    quantity: 1, unitPrice: 1500, costPrice: 1000, totalPrice: 1500,
    totalCost: 1000, profit: 500, saleType: 'regular',
  }];
  return call(uid, 'process_checkout', {
    p_shop_id: shop,
    p_sale_data: {
      id, customerId: null, totalAmount: 1500, totalCOGS: 1000,
      totalProfit: 500, paymentMethod: 'online', splitAmounts: null, items,
      onlineAccountId: account,
      saleDate: '2026-10-05T10:00:00.000Z',
      saleDateClient: '2026-10-05T10:00:00.000Z',
      createdAt: '2026-10-05T10:00:00.000Z',
      actorName: 'Admin 20', actorRole: 'admin',
      clientBuild: 'rehearsal-20', deviceId: 'rehearsal-20',
    },
    p_product_updates: [{ id: product, deduction: 1 }],
    p_bottle_updates: [], p_inventory_logs: [],
    p_customer_id: null, p_credit_increment: 0,
  });
};
await expectError('Hostelcity sale onto Barakahu share refused',
  () => saleOnto(H, H, 'dev20-h', 'askari-barak', 'sale20-h-barak'),
  /not shared|another shop/);
await expectError('Barakahu sale onto Hostelcity share refused',
  () => saleOnto(B, B, 'dev20-b', 'askari-host', 'sale20-b-host'),
  /not shared|another shop/);

// Transfers: own cash -> own share, share-to-share rebalance both
// ways; from the other share and own cash -> other share refused.
const transfer = (uid, shop, from, to, amount, id) => call(uid, 'transfer_funds', {
  p_transfer_id: id, p_out_tx_id: `${id}:out`, p_in_tx_id: `${id}:in`,
  p_shop_id: shop, p_from_account_id: from, p_to_account_id: to, p_amount: amount,
});
await transfer(B, B, cashB, 'askari-barak', 100, 'tr20-cash-own');
ok('Barakahu own cash -> own Askari share', (await balance('askari-barak')) === 300);
await transfer(H, H, cashH, 'askari-host', 100, 'tr20-cash-own-h');
ok('Hostelcity own cash -> own Askari share', (await balance('askari-host')) === 4250);
await transfer(B, B, 'askari-barak', 'askari-host', 50, 'tr20-rebalance-bh');
ok('rebalance Barakahu share -> Hostelcity share',
  (await balance('askari-barak')) === 250 && (await balance('askari-host')) === 4300);
const barakLeg = await q1(
  `select description from public.finance_transactions where id = 'tr20-rebalance-bh:out'`);
ok('Barakahu ledger leg does not name the Hostelcity share',
  !/hostel/i.test(barakLeg.description), barakLeg.description);
await transfer(H, H, 'askari-host', 'askari-barak', 30, 'tr20-rebalance-hb');
ok('rebalance Hostelcity share -> Barakahu share',
  (await balance('askari-host')) === 4270 && (await balance('askari-barak')) === 280);
const barakInLeg = await q1(
  `select description from public.finance_transactions where id = 'tr20-rebalance-hb:in'`);
ok('Barakahu incoming leg does not name the Hostelcity share',
  !/hostel/i.test(barakInLeg.description), barakInLeg.description);
await expectError('transfer FROM other shop share refused (Barakahu caller)',
  () => transfer(B, B, 'askari-host', cashB, 10, 'tr20-from-host'),
  /not shared|another shop/);
await expectError('transfer FROM other shop share refused (Hostelcity caller)',
  () => transfer(H, H, 'askari-barak', cashH, 10, 'tr20-from-barak'),
  /not shared|another shop/);
await expectError('own cash straight into other shop share refused (Barakahu)',
  () => transfer(B, B, cashB, 'askari-host', 10, 'tr20-cash-host'),
  /not shared|another shop/);
await expectError('own cash straight into other shop share refused (Hostelcity)',
  () => transfer(H, H, cashH, 'askari-barak', 10, 'tr20-cash-barak'),
  /not shared|another shop/);
await expectError('cashier transfer into own Askari share blocked',
  () => transfer(CB, B, cashB, 'askari-barak', 10, 'tr20-cashier'),
  /Only the shop admin/);

// Debit guard: out legs limited to the share's own balance.
const directTx = (id, shop, account, type, direction, amount, refType = null) =>
  db.query(
    `insert into public.finance_transactions
       (id, "shopId", "ownerShopId", "accountId", type, direction, amount,
        "referenceId", "referenceType", "occurredAt", "createdAt", "updatedAt")
     values ($1, $2, $2, $3, $4, $5, $6, $1, $7, now(), now(), now())
     on conflict (id) do nothing`,
    [id, shop, account, type, direction, amount, refType]);

let barakBal = await balance('askari-barak'); // 280
let guardErr = null;
try { await payout(B, B, 'askari-barak', barakBal + 1, 'pay20-over'); }
catch (e) { guardErr = e; }
ok('payout above share balance blocked with share-only message',
  !!guardErr && /Askari Bank Barakahu/.test(guardErr.message)
  && guardErr.message.includes(`Rs ${barakBal}`)
  && !/hostel/i.test(guardErr.message) && !/total/i.test(guardErr.message),
  guardErr?.message);
ok('blocked payout leaves balance unchanged', (await balance('askari-barak')) === barakBal);
await expectError('expense above share balance blocked',
  () => call(B, 'record_expense', {
    p_expense_id: 'exp20-over', p_tx_id: 'exp20-over:tx', p_shop_id: B,
    p_category: 'Tea', p_description: 'Over share', p_amount: barakBal + 1,
    p_expense_date: new Date().toISOString(), p_account_id: 'askari-barak',
  }), /share balance/);
await expectError('pay-bill-style out leg above share blocked',
  () => directTx('billpay20-over', B, 'askari-barak', 'expense', 'out', barakBal + 1, 'expense'),
  /share balance/);
await expectError('saleReversal out leg above share blocked (strict)',
  () => directTx('salerev20-over', B, 'askari-barak', 'saleReversal', 'out', barakBal + 1, 'saleReversal'),
  /share balance/);
await expectError('adjustment out leg above share blocked (strict)',
  () => directTx('adj20-over', B, 'askari-barak', 'adjustment', 'out', barakBal + 1, 'adjustment'),
  /share balance/);
// Hostelcity share: blocked above its own share even though the
// combined Askari total would cover it.
const hostBal = await balance('askari-host'); // 4270
await expectError('Hostelcity payout above own share blocked despite combined total covering it',
  () => payout(H, H, 'askari-host', hostBal + 100, 'pay20-host-over'), /share balance/);
ok('blocked Hostelcity payout leaves balance unchanged',
  (await balance('askari-host')) === hostBal);

// Out exactly equal to the share is allowed; in legs always allowed.
await payout(B, B, 'askari-barak', barakBal, 'pay20-exact');
ok('payout exactly equal to share balance allowed',
  (await balance('askari-barak')) === 0);
await transfer(H, H, 'askari-host', 'askari-barak', 200, 'tr20-refill');
ok('in leg into empty share allowed (rebalance refill)',
  (await balance('askari-barak')) === 200);
await directTx('adj20-in', B, 'askari-barak', 'adjustment', 'in', 10, 'adjustment');
ok('direct in leg always allowed', (await balance('askari-barak')) === 210);

// Duplicate transaction id retry passes the guard (idempotent no-op),
// even when the retried amount would now exceed the share.
await payout(B, B, 'askari-barak', 10, 'pay20-dup');
barakBal = await balance('askari-barak'); // 200
const dup = await payout(B, B, 'askari-barak', barakBal + 5000, 'pay20-dup');
ok('duplicate payout id retry passes guard as duplicate no-op',
  dup.status === 'duplicate' && (await balance('askari-barak')) === barakBal);
await directTx('dup20-out', B, 'askari-barak', 'expense', 'out', 10, 'expense');
barakBal = await balance('askari-barak'); // 190
await directTx('dup20-out', B, 'askari-barak', 'expense', 'out', barakBal + 5000, 'expense');
ok('duplicate tx id insert retry passes guard, balance unchanged',
  (await balance('askari-barak')) === barakBal);

// Edit lock: scope/access/class changes refused, rename allowed,
// queued old payloads refused, direct updates forced back.
await expectError('edit shareScope on group share refused',
  () => call(B, 'update_finance_account_v3', {
    p_id: 'askari-barak', p_name: 'Askari Bank Barakahu', p_share_scope: 'sharedLinked',
  }), /bank-group share/);
await expectError('edit accessScope on group share refused',
  () => call(B, 'update_finance_account_v3', {
    p_id: 'askari-barak', p_name: 'Askari Bank Barakahu', p_access_scope: 'allStaff',
  }), /bank-group share/);
await expectError('edit accountClass on group share refused',
  () => call(H, 'update_finance_account_v3', {
    p_id: 'askari-host', p_name: 'Askari Bank Hostelcity', p_account_class: 'cash',
  }), /bank-group share/);
await expectError('queued v2 sharedLinked payload on group share refused',
  () => call(B, 'update_finance_account_v2', {
    p_id: 'askari-barak', p_name: 'Askari Bank Barakahu',
    p_account_class: 'online', p_share_scope: 'sharedLinked',
  }), /bank-group share/);
await db.exec(`
  update public.finance_accounts
     set "shareScope" = 'sharedLinked', "accessScope" = 'allStaff',
         "accountClass" = 'cash', "bankGroupKey" = null,
         "bankGroupTotalShopId" = null
   where id = 'askari-barak'`);
const forced = await acct('askari-barak');
ok('direct update cannot untag or re-share a group share (guard forces values)',
  forced.grp === 'askari' && forced.total_shop === H
  && forced.share === 'shopOnly' && forced.access === 'adminOnly'
  && forced.cls === 'online');
const renamed = await call(B, 'update_finance_account_v3', {
  p_id: 'askari-barak', p_name: 'Askari Bank Barakahu Main',
  p_bank_name: 'Askari Bank', p_account_number: '1234',
});
ok('rename/bank details edit on group share allowed, group fields returned',
  renamed.status === 'applied' && renamed.bankGroupKey === 'askari'
  && renamed.bankGroupTotalShopId === H
  && (await acct('askari-barak')).name === 'Askari Bank Barakahu Main');
await db.exec(read(FILE.path));
ok('rerun after rename preserves tagging (no re-raise)',
  (await acct('askari-barak')).grp === 'askari'
  && (await acct('askari-host')).grp === 'askari');
await call(B, 'update_finance_account_v3', {
  p_id: 'askari-barak', p_name: 'Askari Bank Barakahu',
});
await expectError('archiving a group share blocked with clear reason',
  () => call(B, 'archive_finance_account', { p_id: 'askari-barak' }),
  /bank-group share account and cannot be archived/);
await expectError('cashier cannot edit group share',
  () => call(CB, 'update_finance_account_v3', {
    p_id: 'askari-barak', p_name: 'Askari Bank Barakahu',
  }), /owning shop admin/);

done();
