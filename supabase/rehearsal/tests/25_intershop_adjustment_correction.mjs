// Muse SQL 22: inter-shop adjustment target-live, existing double-count reversed.
import { replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261214160000');
const A = MAIN_SHOP;
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db, { before: {
  '20261214160000_muse_intershop_adjustment_correction.sql': async (d) => {
    await d.exec(`
      insert into public.finance_accounts
        (id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope","isOverdrawn","isArchived","createdAt","updatedAt")
      values ('hostel-payable-test','${A}','${A}','Hostelcity Payable','secondaryBank',-123035,
              'currentLiability','shopOnly',true,false,now(),now())
      on conflict (id) do update set balance=-123035,"accountClass"='currentLiability';
      insert into public.balance_sheet_opening_entries
        (id,"shopId","accountCode","accountName",section,"accountType","counterpartyName",amount,"openingDate",status)
      values ('bs-opening:${A}:hostelcity-payable-adjustment','${A}','2010',
              'Inter-shop Payable Adjustment','currentLiabilities','interShopPayableAdjustment',
              'Hostelcity Shop',3000,'2026-12-14','posted')
      on conflict (id) do update set amount=3000,status='posted',"accountCode"='2010';
      insert into public.chart_of_accounts
        (id,"shopId",code,name,statement,section,"accountClass","normalBalance","cashFlowCategory","isSystem")
      values ('coa:${A}:2010','${A}','2010','Customer Advances','balanceSheet','currentLiabilities','Payable','credit','operating',true),
             ('coa:${A}:2020','${A}','2020','Inter-shop Payable','balanceSheet','currentLiabilities','Payable','credit','financing',true)
      on conflict ("shopId",code) do nothing;
      insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel")
      values ('coamap-test-adjust','${A}','coa:${A}:2010','openingEntry',
              'bs-opening:${A}:hostelcity-payable-adjustment','Adjustment')
      on conflict ("shopId","sourceType","sourceId") do update set "coaId"='coa:${A}:2010';
    `);
  },
}});
ok('Muse SQL 22 exists and migrations apply twice', !!FILE);
const q1 = async (sql,p=[]) => (await db.query(sql,p)).rows[0];
const call = async (fn,args={}) => (await rpc(db,A,fn,args)).rows[0].result;
let row = await q1(`select status,"accountCode" code from public.balance_sheet_opening_entries where id=$1`,
  [`bs-opening:${A}:hostelcity-payable-adjustment`]);
let map = await q1(`select c.code from public.coa_mappings m join public.chart_of_accounts c on c.id=m."coaId"
  where m."sourceId"=$1`, [`bs-opening:${A}:hostelcity-payable-adjustment`]);
ok('existing 3000 adjustment reversed and remapped 2020', row.status==='reversed' && row.code==='2020' && map.code==='2020');
const payload = { partners: [], entries: [{
  id:`bs-opening:${A}:hostelcity-payable-adjustment`, accountCode:'2010',
  accountName:'Inter-shop Payable Adjustment', section:'currentLiabilities',
  accountType:'interShopPayableAdjustment', amount:3000, openingDate:'2026-12-14',
  counterpartyName:'Hostelcity Shop' }]};
await call('apply_balance_sheet_template',{p_shop_id:A,p_payload:payload});
await call('apply_balance_sheet_template',{p_shop_id:A,p_payload:payload});
row = await q1(`select status,amount::float8 amount from public.balance_sheet_opening_entries where id=$1`,
  [`bs-opening:${A}:hostelcity-payable-adjustment`]);
ok('reimport at live=target stays reversed/idempotent', row.status==='reversed');
await db.exec(`update public.finance_accounts set balance=-120035 where id='hostel-payable-test'`);
await call('apply_balance_sheet_template',{p_shop_id:A,p_payload:payload});
row = await q1(`select status,amount::float8 amount,"accountCode" code from public.balance_sheet_opening_entries where id=$1`,
  [`bs-opening:${A}:hostelcity-payable-adjustment`]);
ok('live 120035 imports only 3000 difference on 2020', row.status==='posted' && row.amount===3000 && row.code==='2020');
done();
