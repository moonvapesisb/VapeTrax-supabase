// Muse SQL 31: stock-transfer inter-shop netting + gross repair.
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261219030000');
const A = MAIN_SHOP; // Moon Vapes Hostel City
const B = '55555555-5555-4555-8555-555555555555'; // Moon Vapes Barakahu
const C = '66666666-6666-4666-8666-666666666666'; // cashier B
let grossTransferId = null;
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });

await migrate(db, {
  before: {
    '20261212100000_muse_stock_transfer_receivable_payable.sql': async (d) => {
      await d.exec(`
        insert into auth.users (id, email) values
          ('${B}', 'netting-b@example.invalid'),
          ('${C}', 'netting-c@example.invalid');
        insert into public.profiles (id, username, role, "shopId") values
          ('${B}', 'ownerB', 'admin', '${B}'),
          ('${C}', 'cashierB', 'cashier', '${B}');
        update public.settings set "shopName" = 'Moon Vapes Hostel City' where "shopId" = '${A}';
        insert into public.settings ("shopId", "shopName") values
          ('${B}', 'Moon Vapes Barakahu')
        on conflict ("shopId") do update set "shopName" = excluded."shopName";
        insert into public.shop_links ("shopA", "shopB") values
          (least('${A}'::uuid, '${B}'::uuid), greatest('${A}'::uuid, '${B}'::uuid));

        insert into public.products
          (id, "shopId", name, category, "costPrice", "sellingPrice", "stockQuantity",
           "bottleSize", "pricePerMl", "unitCostPerMl", unit, brand, "minStockLevel")
        values
          ('nt-g4-b', '${B}', 'G4 Mini', 'device', 2150, 3500, 10, null, 0, 0, 'piece', null, 1),
          ('nt-coil-b', '${B}', 'Coil Y', 'coil', 500, 900, 20, null, 0, 0, 'piece', null, 2),
          ('nt-big-b', '${B}', 'Big Device', 'device', 200000, 250000, 2, null, 0, 0, 'piece', null, 1),
          ('nt-missing-b', '${B}', 'Missing Device', 'device', 100, 200, 5, null, 0, 0, 'piece', null, 1),
          ('nt-coil-a', '${A}', 'Coil Y', 'coil', 600, 900, 20, null, 0, 0, 'piece', null, 2);
        insert into public.vendors (id, "shopId", name) values
          ('nt-vendor-b', '${B}', 'Netting Vendor B'),
          ('nt-vendor-a', '${A}', 'Netting Vendor A');
        insert into public.bills
          (id, "shopId", "vendorId", kind, category, description, amount, "billDate", status, "createdAt")
        values
          ('nt-bill-b', '${B}', 'nt-vendor-b', 'inventory', 'Stock', 'B stock', 202650,
           '2026-12-01T12:00:00+05:00', 'unpaid', '2026-12-01T12:00:00+05:00'),
          ('nt-bill-a', '${A}', 'nt-vendor-a', 'inventory', 'Stock', 'A stock', 600,
           '2026-12-01T12:00:00+05:00', 'unpaid', '2026-12-01T12:00:00+05:00');
        insert into public.bill_items
          (id, "shopId", "billId", "productId", "productName", units, "unitPrice", "lineTotal", "createdAt")
        values
          ('nt-bi-g4', '${B}', 'nt-bill-b', 'nt-g4-b', 'G4 Mini', 1, 2150, 2150, '2026-12-01T12:00:00+05:00'),
          ('nt-bi-coilb', '${B}', 'nt-bill-b', 'nt-coil-b', 'Coil Y', 1, 500, 500, '2026-12-01T12:00:00+05:00'),
          ('nt-bi-big', '${B}', 'nt-bill-b', 'nt-big-b', 'Big Device', 1, 200000, 200000, '2026-12-01T12:00:00+05:00'),
          ('nt-bi-coila', '${A}', 'nt-bill-a', 'nt-coil-a', 'Coil Y', 1, 600, 600, '2026-12-01T12:00:00+05:00');

        insert into public.finance_accounts
          (id, "shopId", "ownerShopId", name, type, balance, "isOverdrawn", "isArchived",
           "accountClass", "shareScope", "createdAt", "updatedAt")
        values
          ('nt-recv-a', '${A}', '${A}', 'Barakahu Receivable', 'secondaryBank', 122735, false, false,
           'otherCurrentAsset', 'shopOnly', now(), now()),
          ('nt-pay-b', '${B}', '${B}', 'Hostelcity Payable', 'secondaryBank', -122735, true, false,
           'currentLiability', 'shopOnly', now(), now());
      `);
    },
    // Gross-posted G4 Mini transfer under SQL 10 rules, before SQL 31.
    '20261219030000_muse_transfer_netting.sql': async (d) => {
      const r = (await rpc(d, B, 'transfer_stock', {
        p_client_mutation_id: 'nt-gross-g4', p_to_shop: A,
        p_items: [{ productId: 'nt-g4-b', quantity: 1 }], p_note: null,
      })).rows[0].result;
      grossTransferId = r.transferId;
    },
  },
});

ok('Muse SQL 31 exists and all migrations apply twice', !!FILE && !!grossTransferId);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const q1 = async (sql, p = []) => (await q(sql, p))[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const bal = async id => Number((await q1(
  'select balance::float8 as b from public.finance_accounts where id = $1', [id])).b);
const interBal = async (owner, counterparty, cls) => {
  const r = await q1(
    `select id, name, balance::float8 as b from public.finance_accounts
      where "ownerShopId" = $1 and "counterpartyShopId" = $2 and "accountClass" = $3
        and not "isArchived"`, [owner, counterparty, cls]);
  return r || null;
};
const transfer = (uid, mid, to, items) => call(uid, 'transfer_stock', {
  p_client_mutation_id: mid, p_to_shop: to, p_items: items, p_note: null,
});

// Gross state: existing pair untouched, opposite pair created at 2150.
ok('gross G4 transfer left existing pair at 122735',
  await bal('nt-recv-a') === 122735 && await bal('nt-pay-b') === -122735);
const grossRecvB = await interBal(B, A, 'otherCurrentAsset');
const grossPayA = await interBal(A, B, 'currentLiability');
ok('gross G4 transfer created opposite pair 2150',
  grossRecvB?.b === 2150 && grossPayA?.b === -2150,
  JSON.stringify([grossRecvB, grossPayA]));

// Cashier cannot repair.
await expectError('cashier cannot repair netting', () =>
  call(C, 'repair_stock_transfer_netting', { p_transfer_id: grossTransferId }),
/Only a shop admin/);

// Repair nets it: 122735 -> 120585, gross pair -> 0.
const rep = await call(A, 'repair_stock_transfer_netting', { p_transfer_id: grossTransferId });
ok('repair nets G4 Mini 2150', rep.status === 'netted' && rep.nettedNow === 2150
  && rep.remainderTotal === 0, JSON.stringify(rep));
ok('after repair inter-shop 120585 both sides, gross pair zero',
  await bal('nt-recv-a') === 120585 && await bal('nt-pay-b') === -120585
  && await bal(grossRecvB.id) === 0 && await bal(grossPayA.id) === 0);
const rep2 = await call(B, 'repair_stock_transfer_netting', { p_transfer_id: grossTransferId });
ok('repair idempotent', rep2.status === 'duplicate'
  && await bal('nt-recv-a') === 120585 && await bal(grossRecvB.id) === 0,
  JSON.stringify(rep2));

// Preview shows net effect.
const pv = await call(B, 'preview_transfer_v2', {
  p_to_shop: A, p_items: [{ productId: 'nt-coil-b', quantity: 2 }],
});
ok('preview full offset netting', pv.offsetTotal === 1000 && pv.remainderTotal === 0
  && pv.netting.offsetReceivableAccountName === 'Barakahu Receivable'
  && pv.netting.offsetReceivableBalanceAfter === 119585
  && pv.netting.offsetPayableOwedAfter === 119585, JSON.stringify(pv.netting));

// Full-offset transfer creates no accounts, remainder pair null.
const acctCount = (await q1('select count(*)::int as n from public.finance_accounts')).n;
const full = await transfer(B, 'nt-full-1', A, [{ productId: 'nt-coil-b', quantity: 2 }]);
ok('full offset transfer', full.offsetTotal === 1000 && full.remainderTotal === 0
  && full.receivableAccountId === null && full.payableAccountId === null,
  JSON.stringify(full));
ok('full offset balances 119585, no new accounts',
  await bal('nt-recv-a') === 119585 && await bal('nt-pay-b') === -119585
  && (await q1('select count(*)::int as n from public.finance_accounts')).n === acctCount);

// Partial offset crossing zero: 200000 vs 119585 opposite.
const partial = await transfer(B, 'nt-partial-1', A, [{ productId: 'nt-big-b', quantity: 1 }]);
ok('partial offset split', partial.offsetTotal === 119585 && partial.remainderTotal === 80415,
  JSON.stringify(partial));
ok('partial balances: existing pair zero, gross pair 80415',
  await bal('nt-recv-a') === 0 && await bal('nt-pay-b') === 0
  && await bal(grossRecvB.id) === 80415 && await bal(grossPayA.id) === -80415);

// Reverse partial restores every leg.
const revPartial = await call(B, 'reverse_stock_transfer', {
  p_transfer_id: partial.transferId, p_reason: 'test',
});
ok('reverse partial', revPartial.status === 'reversed'
  && revPartial.offsetTotal === 119585 && revPartial.remainderTotal === 80415);
ok('reverse partial balances restored',
  await bal('nt-recv-a') === 119585 && await bal('nt-pay-b') === -119585
  && await bal(grossRecvB.id) === 0 && await bal(grossPayA.id) === 0);

// Reverse full-offset restores opposite pair.
await call(A, 'reverse_stock_transfer', { p_transfer_id: full.transferId, p_reason: 'test' });
ok('reverse full offset balances 120585',
  await bal('nt-recv-a') === 120585 && await bal('nt-pay-b') === -120585);

// No opposite balance (A -> B, opposite pair is zero): gross remainder.
const noOff = await transfer(A, 'nt-nooff-1', B, [{ productId: 'nt-coil-a', quantity: 1 }]);
ok('no-offset transfer gross', noOff.offsetTotal === 0 && noOff.remainderTotal === 600,
  JSON.stringify(noOff));
ok('no-offset balances grow existing pair to 121185',
  await bal('nt-recv-a') === 121185 && await bal('nt-pay-b') === -121185);
const repNone = await call(A, 'repair_stock_transfer_netting', { p_transfer_id: noOff.transferId });
ok('repair with no opposite balance is nothing_to_net',
  repNone.status === 'nothing_to_net' && await bal('nt-recv-a') === 121185,
  JSON.stringify(repNone));

// Missing last purchase price still blocks, nothing changes.
await expectError('missing last purchase price blocks netted transfer', () =>
  transfer(B, 'nt-missing-1', A, [{ productId: 'nt-missing-b', quantity: 1 }]),
/No last purchase price/);
ok('missing-price refusal changes nothing', await bal('nt-recv-a') === 121185);

// Reverse repaired G4 transfer: offset legs re-increase existing pair.
await call(B, 'reverse_stock_transfer', { p_transfer_id: grossTransferId, p_reason: 'test' });
ok('reverse repaired transfer restores 123335, gross pair stays zero',
  await bal('nt-recv-a') === 123335 && await bal('nt-pay-b') === -123335
  && await bal(grossRecvB.id) === 0 && await bal(grossPayA.id) === 0);

done();
