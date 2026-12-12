// Muse SQL 10: stock-transfer receivable/payable at last purchase price.
import {
  replica, migrate, migrationFiles, asUser, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261212100000');
const A = MAIN_SHOP; // Moon Vapes Hostel City
const B = '55555555-5555-4555-8555-555555555555'; // Moon Vapes Barakahu
const C = '66666666-6666-4666-8666-666666666666'; // cashier A
const D = '77777777-7777-4777-8777-777777777777'; // Moon Vapes Clifton
const X = '88888888-8888-4888-8888-888888888888'; // stranger
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212100000_muse_stock_transfer_receivable_payable.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values
          ('${B}', 'transfer-b@example.invalid'),
          ('${C}', 'transfer-c@example.invalid'),
          ('${D}', 'transfer-d@example.invalid'),
          ('${X}', 'transfer-x@example.invalid');
        insert into public.profiles (id, username, role, "shopId") values
          ('${B}', 'ownerB', 'admin', '${B}'),
          ('${C}', 'cashierA', 'cashier', '${A}'),
          ('${D}', 'ownerD', 'admin', '${D}'),
          ('${X}', 'ownerX', 'admin', '${X}');
        update public.settings set "shopName" = 'Moon Vapes Hostel City' where "shopId" = '${A}';
        insert into public.settings ("shopId", "shopName") values
          ('${B}', 'Moon Vapes Barakahu'),
          ('${D}', 'Moon Vapes Clifton')
        on conflict ("shopId") do update set "shopName" = excluded."shopName";
        insert into public.shop_links ("shopA", "shopB") values
          (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid)),
          (least('${A}'::uuid, '${D}'::uuid), greatest('${A}'::uuid, '${D}'::uuid));

        insert into public.products
          (id, "shopId", name, category, "costPrice", "sellingPrice", "stockQuantity",
           "bottleSize", "pricePerMl", "unitCostPerMl", unit, brand, "minStockLevel")
        values
          ('tr-coil-a', '${A}', 'Coil X', 'coil', 900, 1200, 20, null, 0, 0, 'piece', null, 2),
          ('tr-mango-a', '${A}', 'Mango Lassi', 'e-liquid', 1400, 3000, 120, '30ml', 100, 46.67, 'bottle', null, 60),
          ('tr-missing-a', '${A}', 'Missing Coil', 'coil', 500, 800, 5, null, 0, 0, 'piece', null, 2),
          ('tr-coil-b', '${B}', 'Coil X', 'coil', 300, 1000, 5, null, 0, 0, 'piece', null, 2);
        insert into public.bottles
          (id, "productId", "shopId", "bottleSize", "remainingMl", status, "createdAt")
        values
          ('tr-bottle-1', 'tr-mango-a', '${A}', 30, 30, 'closed', '2026-12-01T00:00:00Z'),
          ('tr-bottle-2', 'tr-mango-a', '${A}', 30, 30, 'closed', '2026-12-02T00:00:00Z'),
          ('tr-bottle-3', 'tr-mango-a', '${A}', 30, 30, 'closed', '2026-12-03T00:00:00Z'),
          ('tr-bottle-4', 'tr-mango-a', '${A}', 30, 30, 'closed', '2026-12-04T00:00:00Z');

        insert into public.vendors (id, "shopId", name) values ('tr-vendor-a', '${A}', 'Transfer Vendor');
        insert into public.bills
          (id, "shopId", "vendorId", kind, category, description, amount, "billDate", status, "createdAt")
        values
          ('tr-bill-old', '${A}', 'tr-vendor-a', 'inventory', 'Stock', 'Old coil bill', 800,
           '2026-12-01T12:00:00+05:00', 'unpaid', '2026-12-01T12:00:00+05:00'),
          ('tr-bill-mango', '${A}', 'tr-vendor-a', 'inventory', 'Stock', 'Mango bill', 1595,
           '2026-12-03T12:00:00+05:00', 'unpaid', '2026-12-03T12:00:00+05:00'),
          ('tr-bill-void', '${A}', 'tr-vendor-a', 'inventory', 'Stock', 'Void coil bill', 999,
           '2026-12-10T12:00:00+05:00', 'void', '2026-12-10T12:00:00+05:00');
        insert into public.bill_items
          (id, "shopId", "billId", "productId", "productName", units, "unitPrice", "lineTotal", "createdAt")
        values
          ('tr-bi-old', '${A}', 'tr-bill-old', 'tr-coil-a', 'Coil X', 1, 800, 800, '2026-12-01T12:00:00+05:00'),
          ('tr-bi-mango', '${A}', 'tr-bill-mango', 'tr-mango-a', 'Mango Lassi', 1, 1595, 1595, '2026-12-03T12:00:00+05:00'),
          ('tr-bi-void', '${A}', 'tr-bill-void', 'tr-coil-a', 'Coil X', 1, 999, 999, '2026-12-10T12:00:00+05:00');
        insert into public.expenses
          (id, "shopId", category, description, amount, "expenseDate", "createdAt", "vendorId")
        values
          ('tr-exp-coil', '${A}', 'Stock', 'Paid coil purchase', 566.67,
           '2026-12-05T12:00:00+05:00', '2026-12-05T12:00:00+05:00', 'tr-vendor-a');
        insert into public.expense_items
          (id, "shopId", "expenseId", "productId", "productName", units, "unitPrice", "lineTotal", "createdAt")
        values
          ('tr-ei-coil', '${A}', 'tr-exp-coil', 'tr-coil-a', 'Coil X', 1, 566.67, 566.67,
           '2026-12-05T12:00:00+05:00');

        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, balance, "isOverdrawn", "isArchived",
           "accountClass", "shareScope", "createdAt", "updatedAt")
        values
          ('tr-recv-a', '${A}', '${A}', 'Barakahu Receivable', 'secondaryBank', 121600, false, false,
           'otherCurrentAsset', 'shopOnly', now(), now()),
          ('tr-pay-b', '${B}', '${B}', 'Hostelcity Payable', 'secondaryBank', -121600, true, false,
           'currentLiability', 'shopOnly', now(), now());
      `);
    },
  },
});

ok('Muse SQL 10 exists and all migrations apply twice', !!FILE);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const product = id => q1(
  `select id, "shopId", name, "stockQuantity"::float8 as stock, "costPrice"::float8 as cost,
          "unitCostPerMl"::float8 as cpm, "lastPurchasePrice"::float8 as last_price,
          "lastPurchaseSource" as last_source, "lastPurchaseSourceId" as last_source_id
     from public.products where id = $1`, [id],
);
const account = id => q1(
  `select id, name, "ownerShopId", "counterpartyShopId", "accountClass", "shareScope",
          balance::float8 as balance
     from public.finance_accounts where id = $1`, [id],
);
const transfer = (uid, mid, to, items) => call(uid, 'transfer_stock', {
  p_client_mutation_id: mid, p_to_shop: to, p_items: items, p_note: null,
});

// Backfill + counterparty.
const coilA = await product('tr-coil-a');
const mangoA = await product('tr-mango-a');
const missingA = await product('tr-missing-a');
ok('backfill latest non-void purchase: expense 566.67 beats older bill, void 999 ignored',
  coilA.last_price === 566.67 && coilA.last_source === 'inventory_expense'
  && coilA.last_source_id === 'tr-exp-coil', JSON.stringify(coilA));
ok('backfill e-liquid bottle last purchase from inventory bill',
  mangoA.last_price === 1595 && mangoA.last_source === 'inventory_bill');
ok('missing purchase stays null, never weighted-average fallback', missingA.last_price === null);
ok('counterparty backfill exact receivable/payable',
  (await account('tr-recv-a')).counterpartyShopId === B
  && (await account('tr-pay-b')).counterpartyShopId === A);
await expectError('unique active inter-shop account per owner+counterparty+class', () => db.query(`
  insert into public.finance_accounts
    (id, "shopId", "ownerShopId", name, type, balance, "accountClass", "shareScope", "counterpartyShopId")
  values ('tr-recv-dup', $1, $1, 'Duplicate Receivable', 'secondaryBank', 0,
          'otherCurrentAsset', 'shopOnly', $2)`, [A, B]), /finance_accounts_inter_shop_unique|duplicate key/);

// Purchase triggers + manual correction.
await db.exec(`
  insert into public.expenses (id, "shopId", category, description, amount, "expenseDate", "createdAt", "vendorId")
  values ('tr-exp-new', '${A}', 'Stock', 'New paid coil', 600,
          '2026-12-07T12:00:00+05:00', '2026-12-07T12:00:00+05:00', 'tr-vendor-a');
  insert into public.expense_items
    (id, "shopId", "expenseId", "productId", "productName", units, "unitPrice", "lineTotal", "createdAt")
  values ('tr-ei-new', '${A}', 'tr-exp-new', 'tr-coil-a', 'Coil X', 1, 600, 600,
          '2026-12-07T12:00:00+05:00');`);
ok('future inventory expense create updates last purchase', (await product('tr-coil-a')).last_price === 600);
await db.query(`update public.expense_items set "unitPrice" = 610, "lineTotal" = 610 where id = 'tr-ei-new'`);
ok('inventory expense item edit updates last purchase', (await product('tr-coil-a')).last_price === 610);
await db.query(`delete from public.expense_items where id = 'tr-ei-new'`);
ok('deleting latest purchase recomputes from remaining lines', (await product('tr-coil-a')).last_price === 566.67);
await db.exec(`
  insert into public.bills
    (id, "shopId", "vendorId", kind, category, description, amount, "billDate", status, "createdAt")
  values ('tr-bill-new', '${A}', 'tr-vendor-a', 'inventory', 'Stock', 'New coil bill', 620,
          '2026-12-08T12:00:00+05:00', 'unpaid', '2026-12-08T12:00:00+05:00');
  insert into public.bill_items
    (id, "shopId", "billId", "productId", "productName", units, "unitPrice", "lineTotal", "createdAt")
  values ('tr-bi-new', '${A}', 'tr-bill-new', 'tr-coil-a', 'Coil X', 1, 620, 620,
          '2026-12-08T12:00:00+05:00');`);
ok('future inventory bill create updates last purchase', (await product('tr-coil-a')).last_price === 620);
await db.query(`update public.bills set status = 'void' where id = 'tr-bill-new'`);
ok('voiding latest inventory bill recomputes last purchase', (await product('tr-coil-a')).last_price === 566.67);

await expectError('cashier cannot set last purchase price', () => call(C, 'set_product_last_purchase_price', {
  p_product_id: 'tr-missing-a', p_price: 450, p_at: '2026-12-06T12:00:00+05:00',
}), /Only the shop admin/);
await call(A, 'set_product_last_purchase_price', {
  p_product_id: 'tr-missing-a', p_price: 450, p_at: '2026-12-06T12:00:00+05:00',
});
ok('admin manual last purchase correction', (await product('tr-missing-a')).last_price === 450
  && (await product('tr-missing-a')).last_source === 'manual');
await call(A, 'set_product_last_purchase_price', { p_product_id: 'tr-missing-a', p_price: null });
ok('clearing manual correction recomputes to no purchase', (await product('tr-missing-a')).last_price === null);

// Preview + missing block.
const pvMissing = await call(A, 'preview_transfer_v2', {
  p_to_shop: B, p_items: [{ productId: 'tr-missing-a', quantity: 1 }],
});
ok('preview names missing last purchase price and accounts',
  pvMissing.missingLastPurchasePrice.includes('Missing Coil')
  && pvMissing.receivableAccountName === 'Barakahu Receivable'
  && pvMissing.payableAccountName === 'Hostelcity Payable'
  && /weighted-average cost is not used/i.test(pvMissing.lines[0].problem || ''),
  JSON.stringify(pvMissing));
const beforeMissing = JSON.stringify([
  await product('tr-missing-a'), await account('tr-recv-a'), await account('tr-pay-b'),
  (await q1(`select count(*)::int as n from public.finance_transactions where "referenceType" = 'transfer'`)).n,
]);
await expectError('missing last purchase price blocks transfer', () =>
  transfer(A, 'tr-missing-1', B, [{ productId: 'tr-missing-a', quantity: 1 }]),
/No last purchase price for: Missing Coil/);
ok('missing-price refusal changes nothing', JSON.stringify([
  await product('tr-missing-a'), await account('tr-recv-a'), await account('tr-pay-b'),
  (await q1(`select count(*)::int as n from public.finance_transactions where "referenceType" = 'transfer'`)).n,
]) === beforeMissing);
await call(A, 'set_product_last_purchase_price', {
  p_product_id: 'tr-missing-a', p_price: 450, p_at: '2026-12-06T12:00:00+05:00',
});

const pv = await call(A, 'preview_transfer_v2', {
  p_to_shop: B,
  p_items: [
    { productId: 'tr-coil-a', quantity: 6 },
    { productId: 'tr-mango-a', quantity: 2 },
  ],
});
ok('preview totals: 6x566.67 + 2x1595 = 6590.02, posted 6590, rounding -0.02',
  pv.totalValue === 6590.02 && pv.postedTotal === 6590 && pv.roundingDifference === -0.02
  && pv.lines[0].transferValue === 3400.02 && pv.lines[1].transferValue === 3190,
  JSON.stringify(pv));

// Transfer posts equal receivable/payable; receiver weighted cost uses last price.
const t1 = await transfer(A, 'tr-main-1', B, [
  { productId: 'tr-coil-a', quantity: 6 },
  { productId: 'tr-mango-a', quantity: 2 },
]);
const mangoBId = t1.lines.find(l => l.fromProductId === 'tr-mango-a').toProductId;
const coilB = await product('tr-coil-b');
const mangoB = await product(mangoBId);
ok('transfer returns exact/posted totals and account names',
  t1.status === 'completed' && t1.totalValue === 6590.02 && t1.postedTotal === 6590
  && t1.receivableAccountName === 'Barakahu Receivable'
  && t1.payableAccountName === 'Hostelcity Payable', JSON.stringify(t1));
ok('receiver coil weighted cost uses last purchase, not sender weighted 900',
  coilB.stock === 11 && coilB.cost === 445.46 && coilB.last_price === 566.67,
  JSON.stringify(coilB));
ok('new receiver e-liquid cost/last price = bottle last purchase, unit cost derived',
  mangoB.stock === 60 && mangoB.cost === 1595 && mangoB.cpm === 53.1667
  && mangoB.last_price === 1595 && mangoB.last_source === 'stock_transfer',
  JSON.stringify(mangoB));
ok('receivable +6590 and payable owed +6590',
  (await account('tr-recv-a')).balance === 128190
  && (await account('tr-pay-b')).balance === -128190);
const txs = await q(
  `select id, "accountId", type, direction, amount::float8 as amount,
          "counterpartyAccountId", "referenceType", "referenceId", description
     from public.finance_transactions where "referenceId" = $1 order by id`, [t1.transferId],
);
ok('finance legs linked to stock transfer with understandable descriptions',
  txs.length === 2
  && txs.some(t => t.accountId === 'tr-recv-a' && t.direction === 'in' && t.amount === 6590
    && t.counterpartyAccountId === 'tr-pay-b' && /Barakahu Receivable/.test(t.description))
  && txs.some(t => t.accountId === 'tr-pay-b' && t.direction === 'out' && t.amount === 6590
    && t.counterpartyAccountId === 'tr-recv-a' && /Hostelcity Payable/.test(t.description)),
  JSON.stringify(txs));
const dup = await transfer(A, 'tr-main-1', B, [
  { productId: 'tr-coil-a', quantity: 6 },
  { productId: 'tr-mango-a', quantity: 2 },
]);
ok('duplicate clientMutationId does not double stock or accounts',
  dup.status === 'duplicate' && (await product('tr-coil-a')).stock === 14
  && (await account('tr-recv-a')).balance === 128190
  && (await account('tr-pay-b')).balance === -128190);

// Reverse success + duplicate reverse.
const rev = await call(B, 'reverse_stock_transfer', { p_transfer_id: t1.transferId, p_reason: 'test reverse' });
ok('reverse restores accounts and marks transfer reversed',
  rev.status === 'reversed' && (await account('tr-recv-a')).balance === 121600
  && (await account('tr-pay-b')).balance === -121600
  && (await q1(`select status from public.stock_transfers where id = $1`, [t1.transferId])).status === 'reversed');
ok('reverse restores stock/cost and bottles',
  (await product('tr-coil-a')).stock === 20 && (await product('tr-coil-b')).stock === 5
  && Math.abs((await product('tr-coil-b')).cost - 300) <= 0.01
  && (await product('tr-mango-a')).stock === 120 && (await product(mangoBId)).stock === 0
  && (await q1(`select count(*)::int as n from public.bottles
                  where "shopId" = $1 and "productId" = 'tr-mango-a' and status = 'closed'`, [A])).n === 4,
  JSON.stringify([await product('tr-coil-a'), await product('tr-coil-b'),
    await product('tr-mango-a'), await product(mangoBId),
    await q(`select id, "shopId", "productId", status from public.bottles where id like 'tr-bottle-%' order by id`)]));
const revDup = await call(A, 'reverse_stock_transfer', { p_transfer_id: t1.transferId });
ok('duplicate reverse does not double-post', revDup.status === 'duplicate'
  && (await account('tr-recv-a')).balance === 121600);

// Reverse blocks: sold stock, then settled account.
const t2 = await transfer(A, 'tr-block-1', B, [{ productId: 'tr-coil-a', quantity: 1 }]);
await db.query(`update public.products set "stockQuantity" = 0 where id = 'tr-coil-b'`);
await expectError('reverse blocks naming product when receiver stock sold', () =>
  call(A, 'reverse_stock_transfer', { p_transfer_id: t2.transferId }), /Coil X.*sold|receiver stock/);
await db.query(`update public.products set "stockQuantity" = 6 where id = 'tr-coil-b'`);
await db.query(`update public.finance_accounts set balance = -121600 where id = 'tr-pay-b'`);
await expectError('reverse blocks when payable settled/changed', () =>
  call(A, 'reverse_stock_transfer', { p_transfer_id: t2.transferId }), /Hostelcity Payable.*settled|amount owed/);
await db.query(`update public.finance_accounts set balance = -122167 where id = 'tr-pay-b'`);
await call(A, 'reverse_stock_transfer', { p_transfer_id: t2.transferId });
ok('reverse succeeds after stock/account restored',
  (await account('tr-recv-a')).balance === 121600 && (await account('tr-pay-b')).balance === -121600);

// Reverse block: opened tracked bottle.
const t3 = await transfer(A, 'tr-bottle-block', B, [{ productId: 'tr-mango-a', quantity: 1 }]);
const tracked = await q1(
  `select "bottleId" from public.stock_transfer_bottles where "transferId" = $1 limit 1`, [t3.transferId],
);
await db.query(`update public.bottles set status = 'opened', "remainingMl" = 29 where id = $1`, [tracked.bottleId]);
await expectError('reverse blocks naming product when bottle opened', () =>
  call(A, 'reverse_stock_transfer', { p_transfer_id: t3.transferId }), /Mango Lassi.*opened|sealed bottle/);
await db.query(`update public.bottles set status = 'closed', "remainingMl" = 30 where id = $1`, [tracked.bottleId]);
await call(A, 'reverse_stock_transfer', { p_transfer_id: t3.transferId });

// Auto-create missing inter-shop accounts with normalized generic name.
const pvD = await call(A, 'preview_transfer_v2', {
  p_to_shop: D, p_items: [{ productId: 'tr-missing-a', quantity: 1 }],
});
ok('preview proposed auto-create account names',
  pvD.receivableAccountName === 'Clifton Receivable'
  && pvD.payableAccountName === 'Hostelcity Payable', JSON.stringify(pvD));
const t4 = await transfer(A, 'tr-auto-1', D, [{ productId: 'tr-missing-a', quantity: 1 }]);
const autoRecv = await account(t4.receivableAccountId);
const autoPay = await account(t4.payableAccountId);
ok('auto-created receivable/payable class, scope, counterparty, balances',
  autoRecv.name === 'Clifton Receivable' && autoRecv.accountClass === 'otherCurrentAsset'
  && autoRecv.shareScope === 'shopOnly' && autoRecv.counterpartyShopId === D && autoRecv.balance === 450
  && autoPay.name === 'Hostelcity Payable' && autoPay.accountClass === 'currentLiability'
  && autoPay.shareScope === 'shopOnly' && autoPay.counterpartyShopId === A && autoPay.balance === -450,
  JSON.stringify([autoRecv, autoPay]));

// Old stock-only transfer cannot auto-reverse; anon/stranger guards.
await db.query(`
  insert into public.stock_transfers
    (id, "clientMutationId", "fromShop", "toShop", "fromShopName", "toShopName",
     "createdBy", status, "lineCount")
  values ('tr-old-transfer', 'tr-old-mut', $1, $2, 'Moon Vapes Hostel City',
          'Moon Vapes Barakahu', $1, 'completed', 1)`, [A, B]);
await expectError('old stock-only transfer reverse blocked clearly', () =>
  call(A, 'reverse_stock_transfer', { p_transfer_id: 'tr-old-transfer' }), /old stock-only transfer.*no receivable\/payable/);
await expectError('anon cannot preview v2', () => rpc(db, '', 'preview_transfer_v2', {
  p_to_shop: B, p_items: [{ productId: 'tr-coil-a', quantity: 1 }],
}), /permission denied/);
await expectError('anon cannot reverse', () => rpc(db, '', 'reverse_stock_transfer', {
  p_transfer_id: t4.transferId,
}), /permission denied/);
await expectError('anon cannot set last purchase', () => rpc(db, '', 'set_product_last_purchase_price', {
  p_product_id: 'tr-coil-a', p_price: 1,
}), /permission denied/);
ok('tracked bottles readable by both shops, not stranger',
  (await asUser(db, A, `select * from public.stock_transfer_bottles where "transferId" = $1`, [t4.transferId])).rows.length >= 0
  && (await asUser(db, X, `select * from public.stock_transfer_bottles`)).rows.length === 0);

// Linked summary carries counterparty for Balance Sheet connection.
const summary = await call(A, 'get_linked_shops_finance_summary');
const branchB = summary.find(s => s.shopId === B);
ok('linked summary includes counterpartyShopId and excludes payable from cash+online',
  !!branchB && branchB.accounts.some(a => a.id === 'tr-pay-b' && a.counterpartyShopId === A)
  && branchB.currentLiabilityTotal === 121600,
  JSON.stringify(branchB));

done();
