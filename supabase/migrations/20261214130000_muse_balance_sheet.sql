-- Created by Muse (Sheru) — Muse SQL 19: Balance Sheet + COA + payables/liability payments/charges
-- Status: Applied live 14 Dec 2026.
-- =====================================================================
-- Balance Sheet (user, 14 Dec 2026), after Muse SQL 16/17/18.
-- Admin-only Detailed Reports Balance Sheet + Opening Balance setup.
--
-- Opening/manual setup is NON-CASH accounting setup only:
--   * balance_sheet_partners: partner name + profit share %
--   * balance_sheet_opening_entries: security deposit, fixed assets,
--     accumulated depreciation, loans/payables by person, other
--     assets/liabilities, retained earnings, partner capital/drawings,
--     inter-shop opening adjustments.
-- These RPCs NEVER insert finance_transactions and NEVER change
-- finance_accounts, sales, stock or customer balances. Accounts are
-- reconciled; opening setup must not move cash/online/Askari.
--
-- Barakahu draft values (partners Talha40/Maaz40/Bahram20, security
-- 30000, fixed assets estimate 200000, pending liabilities 840845)
-- and Hostelcity draft values (partners Talha50/Basit25/Maaz25,
-- capital Talha500000/Basit300000/Maaz0, security 30000, fixed assets estimate
-- 150000, AbdurRafay 14200 term loan; Talha ledger taken 243780,
-- given 122658.64, balance 121121.36 term loan)
-- are NOT seeded by this migration. The app shows editable
-- proposals and only apply_balance_sheet_template, after explicit
-- admin confirm, writes them (deterministic ids, idempotent).
--
-- get_balance_sheet_snapshot is admin-only and returns own shop plus
-- directly linked shops for combined view. Cashier: no table access,
-- no RPC. Edit/reverse/delete snapshot before-rows to
-- private.deleted_rows. Additive and rerun-safe.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.is_cashier()') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.products') is null
     or to_regclass('public.customers') is null
     or to_regclass('public.bills') is null
     or to_regclass('public.shop_links') is null
     or to_regclass('public.credit_waivers') is null then
    raise exception 'apply earlier security/finance/bills migrations and Muse SQL 16/17/18 first';
  end if;
end $$;

create table if not exists public.balance_sheet_partners (
  id              text primary key,
  "shopId"        uuid not null references auth.users(id),
  name            text not null check (btrim(name) <> ''),
  "sharePercent"  numeric not null check ("sharePercent" >= 0 and "sharePercent" <= 100),
  note            text,
  status          text not null default 'active' check (status in ('active','reversed')),
  revision        integer not null default 1,
  "actorName"     text,
  "createdBy"     text,
  "reversedBy"    text,
  "reversedByName" text,
  "reversedAt"    timestamptz,
  "reverseReason" text,
  "createdAt"     timestamptz not null default now(),
  "updatedAt"     timestamptz not null default now()
);
create index if not exists balance_sheet_partners_shop_idx
  on public.balance_sheet_partners ("shopId", status);
create unique index if not exists balance_sheet_partners_active_name_idx
  on public.balance_sheet_partners ("shopId", lower(btrim(name)))
  where status = 'active';

create table if not exists public.balance_sheet_opening_entries (
  id                  text primary key,
  "shopId"            uuid not null references auth.users(id),
  "accountCode"       text not null check (btrim("accountCode") <> ''),
  "accountName"       text not null check (btrim("accountName") <> ''),
  section             text not null check (section in
                        ('currentAssets','fixedAssets','currentLiabilities',
                         'nonCurrentLiabilities','equity')),
  "accountType"       text not null check ("accountType" in
                        ('securityDeposit','fixedAsset','accumulatedDepreciation',
                         'loanPayable','vendorPayable','accruedLiability','otherAsset','otherLiability',
                         'retainedEarnings','partnerCapital','partnerCurrentAccount','partnerDrawings',
                         'interShopReceivable','interShopPayable',
                         'interShopReceivableAdjustment','interShopPayableAdjustment',
                         'prepaidExpense','accruedExpense','customerAdvance')),
  "counterpartyName"  text,
  "counterpartyShopId" uuid,
  "partnerId"         text,
  amount              numeric not null,
  "openingDate"       date not null,
  note                text,
  source              text,
  "ledgerEntries"     jsonb not null default '[]'::jsonb
                        check (jsonb_typeof("ledgerEntries") = 'array'),
  status              text not null default 'posted' check (status in ('posted','reversed')),
  revision            integer not null default 1,
  "actorName"         text,
  "createdBy"         text,
  "reversedBy"        text,
  "reversedByName"    text,
  "reversedAt"        timestamptz,
  "reverseReason"     text,
  "createdAt"         timestamptz not null default now(),
  "updatedAt"         timestamptz not null default now()
);
create index if not exists balance_sheet_opening_shop_idx
  on public.balance_sheet_opening_entries ("shopId", status, "openingDate");
alter table public.balance_sheet_opening_entries
  add column if not exists "ledgerEntries" jsonb not null default '[]'::jsonb;
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'balance_sheet_opening_ledger_entries_array'
       and conrelid = 'public.balance_sheet_opening_entries'::regclass
  ) then
    alter table public.balance_sheet_opening_entries
      add constraint balance_sheet_opening_ledger_entries_array
      check (jsonb_typeof("ledgerEntries") = 'array');
  end if;
end $$;

alter table public.balance_sheet_partners enable row level security;
alter table public.balance_sheet_opening_entries enable row level security;
drop policy if exists balance_sheet_partners_select on public.balance_sheet_partners;
create policy balance_sheet_partners_select on public.balance_sheet_partners
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
    and private.legacy_is_shop_admin("shopId")
  );
drop policy if exists balance_sheet_opening_select on public.balance_sheet_opening_entries;
create policy balance_sheet_opening_select on public.balance_sheet_opening_entries
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
    and private.legacy_is_shop_admin("shopId")
  );
revoke all on table public.balance_sheet_partners,
  public.balance_sheet_opening_entries from public, anon;
grant select on table public.balance_sheet_partners,
  public.balance_sheet_opening_entries to authenticated;

create or replace function private.balance_sheet_admin(p_shop uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop) then
    raise exception 'Only the shop admin/owner can use Balance Sheet setup. Cashiers cannot see or change it.'
      using errcode = '42501';
  end if;
end $$;
revoke all on function private.balance_sheet_admin(uuid) from public, anon, authenticated;

create or replace function private.balance_sheet_actor()
returns text language sql stable security definer set search_path = '' as $$
  select username from public.profiles where id = auth.uid()
$$;
revoke all on function private.balance_sheet_actor() from public, anon, authenticated;

create or replace function public.upsert_balance_sheet_partner(
  p_id text, p_shop_id uuid, p_name text, p_share_percent numeric,
  p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_old public.balance_sheet_partners%rowtype;
        v_row public.balance_sheet_partners%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_id),'') = '' or coalesce(btrim(p_name),'') = '' then
    raise exception 'Partner id and name are required.' using errcode = '22023';
  end if;
  if p_share_percent is null or p_share_percent < 0 or p_share_percent > 100 then
    raise exception 'Partner share must be between 0 and 100 percent.' using errcode = '22023';
  end if;
  select * into v_old from public.balance_sheet_partners where id = p_id for update;
  if found and v_old."shopId" <> p_shop_id then
    raise exception 'That partner id belongs to another shop.' using errcode = '42501';
  end if;
  if found then
    insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
    values ('balance_sheet_partners', v_old.id, p_shop_id, to_jsonb(v_old),
            auth.uid(), 'before balance sheet partner edit');
    update public.balance_sheet_partners set
      name = btrim(p_name), "sharePercent" = p_share_percent,
      note = nullif(btrim(coalesce(p_note,'')),''),
      status = 'active', revision = revision + 1,
      "actorName" = private.balance_sheet_actor(),
      "reversedBy" = null, "reversedByName" = null,
      "reversedAt" = null, "reverseReason" = null, "updatedAt" = now()
    where id = p_id returning * into v_row;
  else
    insert into public.balance_sheet_partners
      (id,"shopId",name,"sharePercent",note,status,revision,"actorName","createdBy")
    values (p_id,p_shop_id,btrim(p_name),p_share_percent,
            nullif(btrim(coalesce(p_note,'')),''),'active',1,
            private.balance_sheet_actor(),auth.uid()::text)
    returning * into v_row;
  end if;
  return jsonb_build_object('status','applied','partner',to_jsonb(v_row));
end $$;
revoke all on function public.upsert_balance_sheet_partner(text,uuid,text,numeric,text)
  from public, anon;
grant execute on function public.upsert_balance_sheet_partner(text,uuid,text,numeric,text)
  to authenticated;

create or replace function public.reverse_balance_sheet_partner(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.balance_sheet_partners%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.balance_sheet_partners
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Partner not found.' using errcode = '22023'; end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','partner',to_jsonb(v_row));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('balance_sheet_partners',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'balance sheet partner reversed'));
  update public.balance_sheet_partners set
    status='reversed', "reversedBy"=auth.uid()::text,
    "reversedByName"=private.balance_sheet_actor(), "reversedAt"=now(),
    "reverseReason"=nullif(btrim(coalesce(p_reason,'')),''), "updatedAt"=now()
  where id=p_id returning * into v_row;
  return jsonb_build_object('status','applied','partner',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_balance_sheet_partner(text,uuid,text) from public, anon;
grant execute on function public.reverse_balance_sheet_partner(text,uuid,text) to authenticated;

create or replace function public.delete_balance_sheet_partner(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.balance_sheet_partners%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.balance_sheet_partners
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('balance_sheet_partners',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'balance sheet partner deleted'));
  delete from public.balance_sheet_partners where id = p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_balance_sheet_partner(text,uuid,text) from public, anon;
grant execute on function public.delete_balance_sheet_partner(text,uuid,text) to authenticated;

drop function if exists public.upsert_balance_sheet_opening_entry(
  text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text);
create or replace function public.upsert_balance_sheet_opening_entry(
  p_id text, p_shop_id uuid, p_account_code text, p_account_name text,
  p_section text, p_account_type text, p_amount numeric, p_opening_date date,
  p_counterparty_name text default null, p_counterparty_shop_id uuid default null,
  p_partner_id text default null, p_note text default null, p_source text default null,
  p_ledger_entries jsonb default '[]'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_old public.balance_sheet_opening_entries%rowtype;
        v_row public.balance_sheet_opening_entries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_id),'')='' or coalesce(btrim(p_account_code),'')=''
     or coalesce(btrim(p_account_name),'')='' or p_opening_date is null then
    raise exception 'Opening entry id, account code/name and date are required.'
      using errcode = '22023';
  end if;
  if p_amount is null then
    raise exception 'Opening amount is required.' using errcode = '22023';
  end if;
  -- Signed amounts only where accounting sign is meaningful.
  if p_ledger_entries is null or jsonb_typeof(p_ledger_entries) <> 'array' then
    raise exception 'Opening ledger entries must be a JSON array.' using errcode = '22023';
  end if;
  if p_account_type not in ('retainedEarnings','partnerCapital','partnerCurrentAccount')
     and p_amount < 0 then
    raise exception 'Opening amount cannot be negative for this account type. Use accumulated depreciation/drawings for contra balances.'
      using errcode = '22023';
  end if;
  if p_partner_id is not null and not exists (
    select 1 from public.balance_sheet_partners
     where id = p_partner_id and "shopId" = p_shop_id) then
    raise exception 'Partner not found in this shop.' using errcode = '22023';
  end if;
  select * into v_old from public.balance_sheet_opening_entries where id = p_id for update;
  if found and v_old."shopId" <> p_shop_id then
    raise exception 'That opening entry id belongs to another shop.' using errcode = '42501';
  end if;
  if found then
    insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
    values ('balance_sheet_opening_entries',v_old.id,p_shop_id,to_jsonb(v_old),
            auth.uid(),'before balance sheet opening entry edit');
    update public.balance_sheet_opening_entries set
      "accountCode"=btrim(p_account_code), "accountName"=btrim(p_account_name),
      section=p_section, "accountType"=p_account_type,
      "counterpartyName"=nullif(btrim(coalesce(p_counterparty_name,'')),''),
      "counterpartyShopId"=p_counterparty_shop_id, "partnerId"=p_partner_id,
      amount=p_amount, "openingDate"=p_opening_date,
      note=nullif(btrim(coalesce(p_note,'')),''),
      source=nullif(btrim(coalesce(p_source,'')),''),
      "ledgerEntries"=p_ledger_entries,
      status='posted', revision=revision+1,
      "actorName"=private.balance_sheet_actor(),
      "reversedBy"=null,"reversedByName"=null,"reversedAt"=null,
      "reverseReason"=null,"updatedAt"=now()
    where id=p_id returning * into v_row;
  else
    insert into public.balance_sheet_opening_entries
      (id,"shopId","accountCode","accountName",section,"accountType",
       "counterpartyName","counterpartyShopId","partnerId",amount,
       "openingDate",note,source,"ledgerEntries",status,revision,"actorName","createdBy")
    values (p_id,p_shop_id,btrim(p_account_code),btrim(p_account_name),
            p_section,p_account_type,
            nullif(btrim(coalesce(p_counterparty_name,'')),''),
            p_counterparty_shop_id,p_partner_id,p_amount,p_opening_date,
            nullif(btrim(coalesce(p_note,'')),''),
            nullif(btrim(coalesce(p_source,'')),''),p_ledger_entries,
            'posted',1,private.balance_sheet_actor(),auth.uid()::text)
    returning * into v_row;
  end if;
  -- Deliberately no finance_transactions / finance_accounts write.
  return jsonb_build_object('status','applied','entry',to_jsonb(v_row),
    'financeEffect','none');
end $$;
revoke all on function public.upsert_balance_sheet_opening_entry(
  text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text,jsonb) from public, anon;
grant execute on function public.upsert_balance_sheet_opening_entry(
  text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text,jsonb) to authenticated;

create or replace function public.reverse_balance_sheet_opening_entry(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.balance_sheet_opening_entries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.balance_sheet_opening_entries
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then raise exception 'Opening entry not found.' using errcode='22023'; end if;
  if v_row.status='reversed' then
    return jsonb_build_object('status','duplicate','entry',to_jsonb(v_row),'financeEffect','none');
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('balance_sheet_opening_entries',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'balance sheet opening entry reversed'));
  update public.balance_sheet_opening_entries set
    status='reversed',"reversedBy"=auth.uid()::text,
    "reversedByName"=private.balance_sheet_actor(),"reversedAt"=now(),
    "reverseReason"=nullif(btrim(coalesce(p_reason,'')),''),"updatedAt"=now()
  where id=p_id returning * into v_row;
  return jsonb_build_object('status','applied','entry',to_jsonb(v_row),'financeEffect','none');
end $$;
revoke all on function public.reverse_balance_sheet_opening_entry(text,uuid,text) from public, anon;
grant execute on function public.reverse_balance_sheet_opening_entry(text,uuid,text) to authenticated;

create or replace function public.delete_balance_sheet_opening_entry(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.balance_sheet_opening_entries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.balance_sheet_opening_entries
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate','financeEffect','none'); end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('balance_sheet_opening_entries',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'balance sheet opening entry deleted'));
  delete from public.balance_sheet_opening_entries where id=p_id;
  return jsonb_build_object('status','applied','financeEffect','none');
end $$;
revoke all on function public.delete_balance_sheet_opening_entry(text,uuid,text) from public, anon;
grant execute on function public.delete_balance_sheet_opening_entry(text,uuid,text) to authenticated;

-- Explicit-confirm template import. Payload ids are deterministic in
-- the app, so confirming twice updates the same draft rows instead of
-- duplicating liabilities. Still no finance effect.
create or replace function public.apply_balance_sheet_template(
  p_shop_id uuid, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_item jsonb; v_partners integer := 0; v_entries integer := 0;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Balance Sheet template payload is required.' using errcode='22023';
  end if;
  for v_item in select value from jsonb_array_elements(coalesce(p_payload->'partners','[]'::jsonb))
  loop
    perform public.upsert_balance_sheet_partner(
      v_item->>'id', p_shop_id, v_item->>'name',
      (v_item->>'sharePercent')::numeric, v_item->>'note');
    v_partners := v_partners + 1;
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_payload->'entries','[]'::jsonb))
  loop
    perform public.upsert_balance_sheet_opening_entry(
      v_item->>'id', p_shop_id, v_item->>'accountCode', v_item->>'accountName',
      v_item->>'section', v_item->>'accountType', (v_item->>'amount')::numeric,
      (v_item->>'openingDate')::date, v_item->>'counterpartyName',
      nullif(v_item->>'counterpartyShopId','')::uuid,
      nullif(v_item->>'partnerId',''), v_item->>'note', v_item->>'source',
      coalesce(v_item->'ledgerEntries','[]'::jsonb));
    v_entries := v_entries + 1;
  end loop;
  return jsonb_build_object('status','applied','partners',v_partners,
    'entries',v_entries,'financeEffect','none');
end $$;
revoke all on function public.apply_balance_sheet_template(uuid,jsonb) from public, anon;
grant execute on function public.apply_balance_sheet_template(uuid,jsonb) to authenticated;

-- Snapshot for own + directly linked shops. Admin only. Finance
-- balanceAsOf is reconstructed from finance_transactions to the
-- Pakistan as-of day; inventory/customer subledgers are current live
-- rows (app labels this when as-of is not today).
create or replace function public.get_balance_sheet_snapshot(
  p_shop_id uuid, p_as_of date default current_date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_as_of date := coalesce(p_as_of, current_date);
  v_year_start date := make_date(extract(year from v_as_of)::integer, 1, 1);
  v_result jsonb;
begin
  perform private.balance_sheet_admin(p_shop_id);
  with shops as (
    select p_shop_id as shop_id, true as is_own
    union
    select case when l."shopA" = p_shop_id then l."shopB" else l."shopA" end, false
      from public.shop_links l
     where l."shopA" = p_shop_id or l."shopB" = p_shop_id
  )
  select jsonb_build_object(
    'asOfDate', v_as_of,
    'yearStart', v_year_start,
    'shops', coalesce(jsonb_agg(shop_obj order by is_own desc, shop_name), '[]'::jsonb)
  ) into v_result
  from (
    select s.is_own,
      private.transfer_shop_name(s.shop_id) as shop_name,
      jsonb_build_object(
        'shopId', s.shop_id,
        'shopName', private.transfer_shop_name(s.shop_id),
        'isOwnShop', s.is_own,
        'financeAccounts', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',a.id,'name',a.name,'type',a.type,
            'accountClass',a."accountClass",'shareScope',a."shareScope",
            'accessScope',a."accessScope",
            'counterpartyShopId',a."counterpartyShopId",
            'bankGroupKey',a."bankGroupKey",
            'bankGroupTotalShopId',a."bankGroupTotalShopId",
            'ownerShopId',a."ownerShopId",'balance',a.balance,
            'balanceAsOf', coalesce((
              select sum(case when t.direction='out' then -abs(t.amount)
                              else abs(t.amount) end)
                from public.finance_transactions t
               where t."accountId" = a.id
                 and (t."occurredAt" at time zone 'Asia/Karachi')::date <= v_as_of
            ), case when exists (
              select 1 from public.finance_transactions t where t."accountId" = a.id
            ) then 0 else a.balance end),
            'isArchived',a."isArchived") order by a."accountClass", lower(a.name))
            from public.finance_accounts a
           where a."ownerShopId" = s.shop_id and not a."isArchived"
        ), '[]'::jsonb),
        'financeTransactions', coalesce((
          select jsonb_agg(to_jsonb(t) order by t."occurredAt")
            from public.finance_transactions t
            join public.finance_accounts a on a.id = t."accountId"
           where a."ownerShopId" = s.shop_id
             and (t."occurredAt" at time zone 'Asia/Karachi')::date <= v_as_of
        ), '[]'::jsonb),
        'products', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',p.id,'name',p.name,'category',p.category,
            'stockQuantity',p."stockQuantity",'costPrice',p."costPrice",
            'unitCostPerMl',p."unitCostPerMl",'bottleSize',p."bottleSize",
            'unit',p.unit,'deletedAt',p."deletedAt") order by lower(p.name))
            from public.products p where p."shopId" = s.shop_id
        ), '[]'::jsonb),
        'customers', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',c.id,'name',c.name,'creditBalance',c."creditBalance",
            'deletedAt',c."deletedAt") order by lower(c.name))
            from public.customers c where c."shopId" = s.shop_id
        ), '[]'::jsonb),
        'bills', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',b.id,'vendorId',b."vendorId",
            'vendorName',(select v.name from public.vendors v where v.id=b."vendorId"),
            'kind',b.kind,'category',b.category,'description',b.description,
            'amount',b.amount,'amountPaid',b."amountPaid",
            'amountPaidAsOf',coalesce((
              select sum(p.amount) from public.bill_payments p
               where p."billId"=b.id and p."paymentDate" <= v_as_of
                 and (p."reversedAt" is null
                      or (p."reversedAt" at time zone 'Asia/Karachi')::date > v_as_of)
            ),0),
            'billDate',b."billDate",'dueDate',b."dueDate",'status',b.status)
            order by b."billDate")
            from public.bills b where b."shopId" = s.shop_id
        ), '[]'::jsonb),
        'vendors', coalesce((
          select jsonb_agg(to_jsonb(v) order by lower(v.name))
            from public.vendors v where v."shopId" = s.shop_id
        ), '[]'::jsonb),
        'openingEntries', coalesce((
          select jsonb_agg(to_jsonb(e) order by e."openingDate", e."accountCode")
            from public.balance_sheet_opening_entries e
           where e."shopId" = s.shop_id
        ), '[]'::jsonb),
        'partners', coalesce((
          select jsonb_agg(to_jsonb(p) order by p.name)
            from public.balance_sheet_partners p
           where p."shopId" = s.shop_id
        ), '[]'::jsonb),
        'liabilityCharges', coalesce((
          select jsonb_agg(to_jsonb(lc) order by lc."chargeDate")
            from public.liability_charges lc where lc."shopId"=s.shop_id
        ), '[]'::jsonb),
        'chartOfAccounts', coalesce((
          select jsonb_agg(to_jsonb(c) order by c.statement,c.section,c.code)
            from public.chart_of_accounts c where c."shopId"=s.shop_id
        ), '[]'::jsonb),
        'coaMappings', coalesce((
          select jsonb_agg(to_jsonb(m) order by m."sourceType",m."sourceId")
            from public.coa_mappings m where m."shopId"=s.shop_id and m."isActive"
        ), '[]'::jsonb),
        'liabilityPayments', coalesce((
          select jsonb_agg(to_jsonb(lp) order by lp."paymentDate")
            from public.liability_payments lp
           where lp."shopId" = s.shop_id
        ), '[]'::jsonb),
        'fundAdditions', coalesce((
          select jsonb_agg(to_jsonb(f) order by f."occurredAt")
            from public.fund_additions f
           where f."shopId" = s.shop_id and f.status='posted'
             and (f."occurredAt" at time zone 'Asia/Karachi')::date <= v_as_of
        ), '[]'::jsonb),
        'sales', coalesce((
          select jsonb_agg(to_jsonb(x) order by x."saleDate")
            from public.sales x
           where x."shopId" = s.shop_id
             and (x."saleDate" at time zone 'Asia/Karachi')::date
                 between v_year_start and v_as_of
        ), '[]'::jsonb),
        'expenses', coalesce((
          select jsonb_agg(to_jsonb(x) order by x."expenseDate")
            from public.expenses x
           where x."shopId" = s.shop_id
             and (x."expenseDate" at time zone 'Asia/Karachi')::date
                 between v_year_start and v_as_of
        ), '[]'::jsonb),
        'inventoryExpenseIds', coalesce((
          select jsonb_agg(distinct ei."expenseId")
            from public.expense_items ei where ei."shopId" = s.shop_id
        ), '[]'::jsonb),
        'cashExcess', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',r.id,'date',r."businessDate",'amount',r.difference,
            'category','Cash Excess',
            'description','Cash Excess — day-end reconciliation ' || r."businessDate"::text,
            'detail',concat_ws(' · ',r."accountName",r.reason)))
            from public.cash_reconciliations r
           where r."shopId"=s.shop_id and r.status in ('submitted','approved')
             and r.difference > 0
             and r."businessDate" between v_year_start and v_as_of
        ), '[]'::jsonb),
        'exchangeFees', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',e.id,'date',e."occurredAt",'amount',e."feeAmount",
            'category','Cash Exchange Fee',
            'description','Customer cash exchange fee','detail',e."customerName"))
            from public.customer_cash_exchanges e
           where e."shopId"=s.shop_id and e.status='posted' and e."feeAmount" > 0
             and (e."occurredAt" at time zone 'Asia/Karachi')::date
                 between v_year_start and v_as_of
        ), '[]'::jsonb)
      ) as shop_obj
    from shops s
  ) q;
  return v_result;
end $$;
revoke all on function public.get_balance_sheet_snapshot(uuid,date) from public, anon;
grant execute on function public.get_balance_sheet_snapshot(uuid,date) to authenticated;

-- Liability payments -------------------------------------------------
-- Vendor bills deliberately stay on existing pay_bill/bill_payments.
-- This table pays opening/manual liabilities, finance current-
-- liability accounts (incl. Hostelcity Payable), Add Funds loans /
-- customer advances, and customer credit-balance advances. Admin only.
do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.finance_transactions'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%referenceType%'
  loop
    execute format('alter table public.finance_transactions drop constraint %I', v_name);
  end loop;
  alter table public.finance_transactions
    add constraint finance_transactions_reference_type_check
    check ("referenceType" is null or "referenceType" in
      ('sale','saleReversal','transfer','payout','expense','expenseReversal',
       'credit','opening','adjustment','cashReconciliation','customerCashExchange',
       'fundAddition','liabilityPayment'));
end $$;

create table if not exists public.liability_payments (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  "targetType"      text not null check ("targetType" in
                      ('openingEntry','financeAccount','fundAddition','customerAdvance')),
  "targetId"        text not null,
  "targetLabel"     text,
  "paidFromAccountId" text not null references public.finance_accounts(id),
  "paidFromAccountName" text,
  amount            numeric not null check (amount > 0 and amount = trunc(amount)),
  "paymentDate"     timestamptz not null default now(),
  reference         text,
  note              text,
  status            text not null default 'posted' check (status in ('posted','reversed')),
  revision          integer not null default 1,
  "outstandingBefore" numeric,
  "outstandingAfter" numeric,
  "actorName"       text,
  "createdBy"       text,
  "reversedBy"      text,
  "reversedByName"  text,
  "reversedAt"      timestamptz,
  "reverseReason"   text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now()
);
create index if not exists liability_payments_shop_idx
  on public.liability_payments ("shopId", status, "paymentDate" desc);
create index if not exists liability_payments_target_idx
  on public.liability_payments ("shopId", "targetType", "targetId", status);

alter table public.liability_payments enable row level security;
drop policy if exists liability_payments_select on public.liability_payments;
create policy liability_payments_select on public.liability_payments
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
    and private.legacy_is_shop_admin("shopId")
  );
revoke all on table public.liability_payments from public, anon;
grant select on table public.liability_payments to authenticated;

create or replace function private.liability_outstanding(
  p_shop uuid, p_target_type text, p_target_id text,
  p_exclude_payment_id text default null)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare v_base numeric; v_paid numeric;
begin
  if p_target_type = 'openingEntry' then
    select amount into v_base from public.balance_sheet_opening_entries
     where id = p_target_id and "shopId" = p_shop and status = 'posted'
       and section in ('currentLiabilities','nonCurrentLiabilities');
  elsif p_target_type = 'financeAccount' then
    select -balance into v_base from public.finance_accounts
     where id = p_target_id and "ownerShopId" = p_shop
       and "accountClass" = 'currentLiability' and not "isArchived";
    -- Finance balance already includes posted liability payments, so
    -- outstanding is the live owed amount; do not subtract again.
    return v_base;
  elsif p_target_type = 'fundAddition' then
    select amount into v_base from public.fund_additions
     where id = p_target_id and "shopId" = p_shop and status = 'posted'
       and "sourceType" in ('loanReceived','customerAdvance','other');
  elsif p_target_type = 'customerAdvance' then
    select -"creditBalance" into v_base from public.customers
     where id = p_target_id and "shopId" = p_shop and "creditBalance" < 0;
    return v_base;
  else
    raise exception 'Unknown liability target type.' using errcode = '22023';
  end if;
  if v_base is null then return null; end if;
  select coalesce(sum(amount),0) into v_paid
    from public.liability_payments
   where "shopId" = p_shop and "targetType" = p_target_type
     and "targetId" = p_target_id and status = 'posted'
     and (p_exclude_payment_id is null or id <> p_exclude_payment_id);
  return round((v_base - v_paid) * 100) / 100;
end $$;
revoke all on function private.liability_outstanding(uuid,text,text,text)
  from public, anon, authenticated;

create or replace function private.liability_payment_apply(
  p_row public.liability_payments, p_sign integer, p_suffix text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_source public.finance_accounts%rowtype;
  v_target public.finance_accounts%rowtype;
  v_desc text := 'Liability payment — ' || coalesce(p_row."targetLabel", p_row."targetId");
begin
  select * into v_source from public.finance_accounts
   where id = p_row."paidFromAccountId";
  -- Source leg: pay = out, reversal/edit-undo = in.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'liabpay:' || p_row.id || ':source:' || p_suffix,
    p_row."shopId", v_source."ownerShopId", p_row."paidFromAccountId",
    case when p_row."targetType"='financeAccount' then p_row."targetId" else null end,
    'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc,
    concat_ws(' · ', nullif(p_row.reference,''), nullif(p_row.note,'')),
    p_row.id, 'liabilityPayment', coalesce(p_row."actorName",'Admin'),
    'admin', auth.uid()::text, p_row."paymentDate", now(), now())
  on conflict (id) do nothing;

  if p_row."targetType" = 'financeAccount' then
    select * into v_target from public.finance_accounts where id = p_row."targetId";
    insert into public.finance_transactions (
      id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
      amount,description,notes,"referenceId","referenceType","actorName",
      "actorRole","createdBy","occurredAt","createdAt","updatedAt")
    values (
      'liabpay:' || p_row.id || ':target:' || p_suffix,
      p_row."shopId", v_target."ownerShopId", p_row."targetId",
      p_row."paidFromAccountId",
      'adjustment',
      case when p_sign > 0 then 'in' else 'out' end,
      p_row.amount, v_desc,
      concat_ws(' · ', nullif(p_row.reference,''), nullif(p_row.note,'')),
      p_row.id, 'liabilityPayment', coalesce(p_row."actorName",'Admin'),
      'admin', auth.uid()::text, p_row."paymentDate", now(), now())
    on conflict (id) do nothing;
  elsif p_row."targetType" = 'customerAdvance' then
    update public.customers
       set "creditBalance" = round(("creditBalance" + p_sign * p_row.amount) * 100) / 100,
           "updatedAt" = now()
     where id = p_row."targetId" and "shopId" = p_row."shopId";
  end if;
end $$;
revoke all on function private.liability_payment_apply(public.liability_payments,integer,text)
  from public, anon, authenticated;

create or replace function private.liability_payment_validate(
  p_shop uuid, p_target_type text, p_target_id text,
  p_paid_from_account_id text, p_amount numeric, p_payment_date timestamptz,
  p_exclude_payment_id text default null)
returns table(outstanding numeric, target_label text, source_name text)
language plpgsql stable security definer set search_path = '' as $$
declare v_source public.finance_accounts%rowtype;
begin
  perform private.balance_sheet_admin(p_shop);
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Liability payment amount must be whole rupees above zero.'
      using errcode = '22023';
  end if;
  if p_payment_date is not null and p_payment_date > now() + interval '1 day' then
    raise exception 'Liability payment date cannot be in the future.' using errcode = '22023';
  end if;
  v_source := private.finance_check_write_account(p_shop, p_paid_from_account_id);
  if v_source."ownerShopId" <> p_shop
     or coalesce(v_source."accountClass",'online') not in ('cash','online') then
    raise exception 'Pay liability only from this shop Cash/Online account (Askari own share allowed for admin).'
      using errcode = '22023';
  end if;
  outstanding := private.liability_outstanding(
    p_shop, p_target_type, p_target_id, p_exclude_payment_id);
  if outstanding is null then
    raise exception 'Liability not found in this shop, or it is not a payable liability.'
      using errcode = '22023';
  end if;
  -- When editing, finance/customer outstanding already reflects the old
  -- payment; add it back for the available amount.
  if p_exclude_payment_id is not null
     and p_target_type in ('financeAccount','customerAdvance') then
    outstanding := outstanding + coalesce((
      select amount from public.liability_payments
       where id = p_exclude_payment_id and status='posted'), 0);
  end if;
  if p_amount > outstanding then
    raise exception 'Payment Rs % is more than liability outstanding Rs %.',
      p_amount, outstanding using errcode = '22023';
  end if;
  target_label := case p_target_type
    when 'openingEntry' then (select concat_ws(' — ', "accountName", "counterpartyName")
      from public.balance_sheet_opening_entries where id = p_target_id)
    when 'financeAccount' then (select name from public.finance_accounts where id = p_target_id)
    when 'fundAddition' then (select concat_ws(' — ', "sourceType", "sourceName")
      from public.fund_additions where id = p_target_id)
    when 'customerAdvance' then (select name || ' — customer advance'
      from public.customers where id = p_target_id)
  end;
  source_name := v_source.name;
  return next;
end $$;
revoke all on function private.liability_payment_validate(uuid,text,text,text,numeric,timestamptz,text)
  from public, anon, authenticated;

create or replace function public.create_liability_payment(
  p_id text, p_shop_id uuid, p_target_type text, p_target_id text,
  p_paid_from_account_id text, p_amount numeric,
  p_payment_date timestamptz default now(),
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.liability_payments%rowtype;
        v_check record;
begin
  if coalesce(btrim(p_id),'') = '' then
    raise exception 'Liability payment id is required.' using errcode='22023';
  end if;
  select * into v_row from public.liability_payments where id = p_id;
  if found then
    if v_row."shopId" <> p_shop_id then
      raise exception 'That liability payment id belongs to another shop.' using errcode='42501';
    end if;
    return jsonb_build_object('status','duplicate','payment',to_jsonb(v_row));
  end if;
  select * into v_check from private.liability_payment_validate(
    p_shop_id,p_target_type,p_target_id,p_paid_from_account_id,
    p_amount,coalesce(p_payment_date,now()),null);
  perform 1 from public.finance_accounts
   where id in (p_paid_from_account_id,
                case when p_target_type='financeAccount' then p_target_id else p_paid_from_account_id end)
   order by id for update;
  insert into public.liability_payments (
    id,"shopId","targetType","targetId","targetLabel","paidFromAccountId",
    "paidFromAccountName",amount,"paymentDate",reference,note,status,revision,
    "outstandingBefore","outstandingAfter","actorName","createdBy")
  values (p_id,p_shop_id,p_target_type,p_target_id,v_check.target_label,
          p_paid_from_account_id,v_check.source_name,p_amount,
          coalesce(p_payment_date,now()),
          nullif(btrim(coalesce(p_reference,'')),''),
          nullif(btrim(coalesce(p_note,'')),''),
          'posted',1,v_check.outstanding,
          round((v_check.outstanding-p_amount)*100)/100,
          private.balance_sheet_actor(),auth.uid()::text)
  returning * into v_row;
  perform private.liability_payment_apply(v_row, 1, 'r1');
  return jsonb_build_object('status','applied','payment',to_jsonb(v_row));
end $$;
revoke all on function public.create_liability_payment(text,uuid,text,text,text,numeric,timestamptz,text,text)
  from public, anon;
grant execute on function public.create_liability_payment(text,uuid,text,text,text,numeric,timestamptz,text,text)
  to authenticated;

create or replace function public.update_liability_payment(
  p_id text, p_shop_id uuid, p_paid_from_account_id text, p_amount numeric,
  p_payment_date timestamptz default now(),
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_old public.liability_payments%rowtype;
        v_row public.liability_payments%rowtype;
        v_check record;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_old from public.liability_payments
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then raise exception 'Liability payment not found.' using errcode='22023'; end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed liability payment cannot be edited.' using errcode='22023';
  end if;
  select * into v_check from private.liability_payment_validate(
    p_shop_id,v_old."targetType",v_old."targetId",p_paid_from_account_id,
    p_amount,coalesce(p_payment_date,v_old."paymentDate"),p_id);
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('liability_payments',v_old.id,p_shop_id,to_jsonb(v_old),auth.uid(),
          'before liability payment edit');
  perform private.liability_payment_apply(v_old,-1,'undo-r'||v_old.revision::text);
  update public.liability_payments set
    "paidFromAccountId"=p_paid_from_account_id,
    "paidFromAccountName"=v_check.source_name,
    amount=p_amount,"paymentDate"=coalesce(p_payment_date,"paymentDate"),
    reference=nullif(btrim(coalesce(p_reference,'')),''),
    note=nullif(btrim(coalesce(p_note,'')),''),
    "outstandingBefore"=v_check.outstanding,
    "outstandingAfter"=round((v_check.outstanding-p_amount)*100)/100,
    revision=revision+1,"actorName"=private.balance_sheet_actor(),"updatedAt"=now()
  where id=p_id returning * into v_row;
  perform private.liability_payment_apply(v_row,1,'r'||v_row.revision::text);
  return jsonb_build_object('status','applied','payment',to_jsonb(v_row));
end $$;
revoke all on function public.update_liability_payment(text,uuid,text,numeric,timestamptz,text,text)
  from public, anon;
grant execute on function public.update_liability_payment(text,uuid,text,numeric,timestamptz,text,text)
  to authenticated;

create or replace function public.reverse_liability_payment(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.liability_payments%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.liability_payments
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then raise exception 'Liability payment not found.' using errcode='22023'; end if;
  if v_row.status='reversed' then
    return jsonb_build_object('status','duplicate','payment',to_jsonb(v_row));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('liability_payments',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'liability payment reversed'));
  perform private.liability_payment_apply(v_row,-1,'reverse-r'||v_row.revision::text);
  update public.liability_payments set
    status='reversed',"reversedBy"=auth.uid()::text,
    "reversedByName"=private.balance_sheet_actor(),"reversedAt"=now(),
    "reverseReason"=nullif(btrim(coalesce(p_reason,'')),''),"updatedAt"=now()
  where id=p_id returning * into v_row;
  return jsonb_build_object('status','applied','payment',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_liability_payment(text,uuid,text) from public, anon;
grant execute on function public.reverse_liability_payment(text,uuid,text) to authenticated;

create or replace function public.delete_liability_payment(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.liability_payments%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.liability_payments
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row.status='posted' then
    perform private.liability_payment_apply(v_row,-1,'delete-r'||v_row.revision::text);
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('liability_payments',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'liability payment deleted'));
  delete from public.liability_payments where id=p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_liability_payment(text,uuid,text) from public, anon;
grant execute on function public.delete_liability_payment(text,uuid,text) to authenticated;


-- Central Chart of Accounts ------------------------------------------
create table if not exists public.chart_of_accounts (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  code              text not null,
  name              text not null,
  statement         text not null check (statement in ('balanceSheet','profitLoss','cashFlow')),
  section           text not null,
  "accountClass"    text not null,
  "normalBalance"   text not null check ("normalBalance" in ('debit','credit')),
  "shopScope"       text not null default 'shopOnly'
                      check ("shopScope" in ('shopOnly','sharedLinked','combinedOnly')),
  "counterpartyType" text,
  "counterpartyName" text,
  "counterpartyShopId" uuid,
  "parentId"        text references public.chart_of_accounts(id),
  "openingBalance"  numeric not null default 0,
  "cashFlowCategory" text not null default 'operating'
                      check ("cashFlowCategory" in ('operating','investing','financing','nonCash')),
  "isActive"        boolean not null default true,
  "isSystem"        boolean not null default false,
  "sortOrder"       integer not null default 0,
  note              text,
  "createdBy"       text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now(),
  unique ("shopId", code)
);
create index if not exists chart_of_accounts_shop_idx
  on public.chart_of_accounts ("shopId", statement, section, code);

create table if not exists public.coa_mappings (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  "coaId"           text not null references public.chart_of_accounts(id),
  "sourceType"      text not null check ("sourceType" in
                      ('financeAccount','expenseCategory','vendor','customer','partner',
                       'openingEntry','loan','productCategory','systemKey')),
  "sourceId"        text not null,
  "sourceLabel"     text,
  "cashFlowCategory" text not null default 'operating'
                      check ("cashFlowCategory" in ('operating','investing','financing','nonCash')),
  "isActive"        boolean not null default true,
  note              text,
  "createdBy"       text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now(),
  unique ("shopId", "sourceType", "sourceId")
);
create index if not exists coa_mappings_shop_idx
  on public.coa_mappings ("shopId", "sourceType", "sourceId");

alter table public.chart_of_accounts enable row level security;
alter table public.coa_mappings enable row level security;
drop policy if exists chart_of_accounts_select on public.chart_of_accounts;
create policy chart_of_accounts_select on public.chart_of_accounts
  for select using (private.is_shop_member("shopId") and not private.is_cashier()
                    and private.legacy_is_shop_admin("shopId"));
drop policy if exists coa_mappings_select on public.coa_mappings;
create policy coa_mappings_select on public.coa_mappings
  for select using (private.is_shop_member("shopId") and not private.is_cashier()
                    and private.legacy_is_shop_admin("shopId"));
revoke all on table public.chart_of_accounts, public.coa_mappings from public, anon;
grant select on table public.chart_of_accounts, public.coa_mappings to authenticated;

create or replace function public.upsert_chart_account(
  p_id text, p_shop_id uuid, p_code text, p_name text, p_statement text,
  p_section text, p_account_class text, p_normal_balance text,
  p_shop_scope text default 'shopOnly', p_counterparty_type text default null,
  p_counterparty_name text default null, p_counterparty_shop_id uuid default null,
  p_parent_id text default null, p_opening_balance numeric default 0,
  p_cash_flow_category text default 'operating', p_is_active boolean default true,
  p_sort_order integer default 0, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.chart_of_accounts%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_id),'')='' or coalesce(btrim(p_code),'')=''
     or coalesce(btrim(p_name),'')='' or coalesce(btrim(p_section),'')=''
     or coalesce(btrim(p_account_class),'')='' then
    raise exception 'COA id, code, name, section and class are required.' using errcode='22023';
  end if;
  if p_statement not in ('balanceSheet','profitLoss','cashFlow')
     or p_normal_balance not in ('debit','credit')
     or coalesce(p_shop_scope,'shopOnly') not in ('shopOnly','sharedLinked','combinedOnly')
     or coalesce(p_cash_flow_category,'operating') not in ('operating','investing','financing','nonCash') then
    raise exception 'Invalid COA statement, normal balance, scope or cash-flow category.' using errcode='22023';
  end if;
  if p_parent_id is not null and not exists (
    select 1 from public.chart_of_accounts
     where id=p_parent_id and "shopId"=p_shop_id and id<>p_id) then
    raise exception 'Parent COA account not found in this shop.' using errcode='22023';
  end if;
  if exists (select 1 from public.chart_of_accounts
              where "shopId"=p_shop_id and code=btrim(p_code) and id<>p_id) then
    raise exception 'COA code % already exists in this shop.', btrim(p_code) using errcode='22023';
  end if;
  insert into public.chart_of_accounts (
    id,"shopId",code,name,statement,section,"accountClass","normalBalance",
    "shopScope","counterpartyType","counterpartyName","counterpartyShopId",
    "parentId","openingBalance","cashFlowCategory","isActive","sortOrder",note,"createdBy")
  values (p_id,p_shop_id,btrim(p_code),btrim(p_name),p_statement,btrim(p_section),
          btrim(p_account_class),p_normal_balance,coalesce(p_shop_scope,'shopOnly'),
          nullif(btrim(coalesce(p_counterparty_type,'')),''),
          nullif(btrim(coalesce(p_counterparty_name,'')),''),
          p_counterparty_shop_id,p_parent_id,coalesce(p_opening_balance,0),
          coalesce(p_cash_flow_category,'operating'),coalesce(p_is_active,true),
          coalesce(p_sort_order,0),nullif(btrim(coalesce(p_note,'')),''),
          auth.uid()::text)
  on conflict (id) do update set
    code=excluded.code,name=excluded.name,statement=excluded.statement,
    section=excluded.section,"accountClass"=excluded."accountClass",
    "normalBalance"=excluded."normalBalance","shopScope"=excluded."shopScope",
    "counterpartyType"=excluded."counterpartyType",
    "counterpartyName"=excluded."counterpartyName",
    "counterpartyShopId"=excluded."counterpartyShopId",
    "parentId"=excluded."parentId","openingBalance"=excluded."openingBalance",
    "cashFlowCategory"=excluded."cashFlowCategory","isActive"=excluded."isActive",
    "sortOrder"=excluded."sortOrder",note=excluded.note,"updatedAt"=now()
  where public.chart_of_accounts."shopId"=p_shop_id
  returning * into v_row;
  if v_row.id is null then
    raise exception 'That COA id belongs to another shop.' using errcode='42501';
  end if;
  return jsonb_build_object('status','applied','account',to_jsonb(v_row));
end $$;
revoke all on function public.upsert_chart_account(text,uuid,text,text,text,text,text,text,text,text,text,uuid,text,numeric,text,boolean,integer,text)
  from public, anon;
grant execute on function public.upsert_chart_account(text,uuid,text,text,text,text,text,text,text,text,text,uuid,text,numeric,text,boolean,integer,text)
  to authenticated;

create or replace function public.archive_chart_account(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.chart_of_accounts%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.chart_of_accounts
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then raise exception 'COA account not found.' using errcode='22023'; end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('chart_of_accounts',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'COA account archived'));
  update public.chart_of_accounts set "isActive"=false,"updatedAt"=now()
   where id=p_id returning * into v_row;
  return jsonb_build_object('status','applied','account',to_jsonb(v_row));
end $$;
revoke all on function public.archive_chart_account(text,uuid,text) from public, anon;
grant execute on function public.archive_chart_account(text,uuid,text) to authenticated;

create or replace function public.delete_chart_account(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.chart_of_accounts%rowtype; v_block text;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.chart_of_accounts
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row."isSystem" then v_block := 'System COA account — archive it instead of deleting.';
  elsif exists (select 1 from public.chart_of_accounts where "parentId"=p_id) then
    v_block := 'COA account has child accounts — move or delete children first.';
  elsif exists (select 1 from public.coa_mappings where "coaId"=p_id and "isActive") then
    v_block := 'COA account has active mappings — remove mappings first.';
  elsif coalesce(v_row."openingBalance",0) <> 0 then
    v_block := 'COA account has an opening balance — set it to zero or archive.';
  end if;
  if v_block is not null then
    raise exception '%', v_block using errcode='22023';
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('chart_of_accounts',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'COA account deleted'));
  delete from public.coa_mappings where "coaId"=p_id;
  delete from public.chart_of_accounts where id=p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_chart_account(text,uuid,text) from public, anon;
grant execute on function public.delete_chart_account(text,uuid,text) to authenticated;

create or replace function public.upsert_coa_mapping(
  p_id text, p_shop_id uuid, p_coa_id text, p_source_type text,
  p_source_id text, p_source_label text default null,
  p_cash_flow_category text default 'operating', p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.coa_mappings%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if not exists (select 1 from public.chart_of_accounts
                  where id=p_coa_id and "shopId"=p_shop_id and "isActive") then
    raise exception 'Active COA account not found in this shop.' using errcode='22023';
  end if;
  if p_source_type not in ('financeAccount','expenseCategory','vendor','customer','partner',
                           'openingEntry','loan','productCategory','systemKey')
     or coalesce(btrim(p_source_id),'')=''
     or coalesce(p_cash_flow_category,'operating') not in ('operating','investing','financing','nonCash') then
    raise exception 'Invalid COA mapping source or cash-flow category.' using errcode='22023';
  end if;
  insert into public.coa_mappings (
    id,"shopId","coaId","sourceType","sourceId","sourceLabel",
    "cashFlowCategory","isActive",note,"createdBy")
  values (p_id,p_shop_id,p_coa_id,p_source_type,btrim(p_source_id),
          nullif(btrim(coalesce(p_source_label,'')),''),
          coalesce(p_cash_flow_category,'operating'),true,
          nullif(btrim(coalesce(p_note,'')),''),auth.uid()::text)
  on conflict ("shopId","sourceType","sourceId") do update set
    "coaId"=excluded."coaId","sourceLabel"=excluded."sourceLabel",
    "cashFlowCategory"=excluded."cashFlowCategory","isActive"=true,
    note=excluded.note,"updatedAt"=now()
  returning * into v_row;
  return jsonb_build_object('status','applied','mapping',to_jsonb(v_row));
end $$;
revoke all on function public.upsert_coa_mapping(text,uuid,text,text,text,text,text,text)
  from public, anon;
grant execute on function public.upsert_coa_mapping(text,uuid,text,text,text,text,text,text)
  to authenticated;

create or replace function public.delete_coa_mapping(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.coa_mappings%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.coa_mappings
   where id=p_id and "shopId"=p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('coa_mappings',v_row.id,p_shop_id,to_jsonb(v_row),auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''),'COA mapping deleted'));
  delete from public.coa_mappings where id=p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_coa_mapping(text,uuid,text) from public, anon;
grant execute on function public.delete_coa_mapping(text,uuid,text) to authenticated;

create or replace function public.apply_chart_of_accounts_seed(
  p_shop_id uuid, p_template text default 'generic')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_count integer := 0; r record;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(p_template,'generic') not in ('generic','barakahu','hostelcity') then
    raise exception 'Unknown COA seed template.' using errcode='22023';
  end if;
  for r in
    select * from (values
      ('1000','Shop Cash','balanceSheet','currentAssets','Cash','debit','operating'),
      ('1010','Online / Bank Accounts','balanceSheet','currentAssets','Online','debit','operating'),
      ('1020','Askari Bank Share','balanceSheet','currentAssets','Online','debit','operating'),
      ('1100','Customer Receivables','balanceSheet','currentAssets','Receivable','debit','operating'),
      ('1110','Inter-shop Receivable','balanceSheet','currentAssets','Receivable','debit','financing'),
      ('1120','Other Current Assets','balanceSheet','currentAssets','Other Current Asset','debit','operating'),
      ('1200','Inventory at Cost','balanceSheet','currentAssets','Inventory','debit','operating'),
      ('1300','Security Deposit','balanceSheet','nonCurrentAssets','Other Asset','debit','investing'),
      ('1400','Fixed Assets','balanceSheet','nonCurrentAssets','Fixed Asset','debit','investing'),
      ('1410','Accumulated Depreciation','balanceSheet','nonCurrentAssets','Contra Asset','credit','nonCash'),
      ('2000','Vendor Payables','balanceSheet','currentLiabilities','Payable','credit','operating'),
      ('2010','Customer Advances','balanceSheet','currentLiabilities','Payable','credit','operating'),
      ('2020','Inter-shop Payable','balanceSheet','currentLiabilities','Payable','credit','financing'),
      ('2030','Other Current Liabilities','balanceSheet','currentLiabilities','Payable','credit','operating'),
      ('2100','Loans Payable','balanceSheet','nonCurrentLiabilities','Loan','credit','financing'),
      ('3000','Partner Capital','balanceSheet','equity','Equity','credit','financing'),
      ('3100','Retained Earnings','balanceSheet','equity','Equity','credit','nonCash'),
      ('3200','Current Year Profit / Loss','balanceSheet','equity','Equity','credit','nonCash'),
      ('4000','Sales Revenue','profitLoss','revenue','Revenue','credit','operating'),
      ('5000','Cost of Goods Sold','profitLoss','cogs','COGS','debit','operating'),
      ('6000','Operating Expenses','profitLoss','operatingExpenses','Expense','debit','operating'),
      ('6100','Employee Allowance','profitLoss','operatingExpenses','Expense','debit','nonCash'),
      ('6200','Credit Waiver','profitLoss','operatingExpenses','Expense','debit','nonCash'),
      ('7000','Other Income','profitLoss','otherIncome','Income','credit','operating'),
      ('8000','Operating Cash Flow','cashFlow','operating','Cash Flow','debit','operating'),
      ('8100','Investing Cash Flow','cashFlow','investing','Cash Flow','debit','investing'),
      ('8200','Financing Cash Flow','cashFlow','financing','Cash Flow','debit','financing')
    ) as t(code,name,statement,section,account_class,normal_balance,cf)
  loop
    insert into public.chart_of_accounts (
      id,"shopId",code,name,statement,section,"accountClass","normalBalance",
      "cashFlowCategory","isSystem","sortOrder","createdBy")
    values ('coa:'||p_shop_id::text||':'||r.code,p_shop_id,r.code,r.name,
            r.statement,r.section,r.account_class,r.normal_balance,r.cf,true,
            r.code::integer,auth.uid()::text)
    on conflict ("shopId",code) do nothing;
    v_count := v_count + 1;
  end loop;

  -- System-key mappings used by reports until admin maps finer sources.
  insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel","cashFlowCategory","createdBy")
  select 'coamap:'||p_shop_id::text||':'||m.source_key, p_shop_id, c.id,
         'systemKey', m.source_key, m.label, m.cf, auth.uid()::text
    from (values
      ('cash','1000','Shop Cash','operating'),
      ('online','1010','Online / Bank','operating'),
      ('askari','1020','Askari share','operating'),
      ('customerReceivables','1100','Customer receivables','operating'),
      ('interShopReceivable','1110','Inter-shop receivable','financing'),
      ('inventory','1200','Inventory','operating'),
      ('vendorPayables','2000','Vendor open bills','operating'),
      ('customerAdvances','2010','Customer advances','operating'),
      ('interShopPayable','2020','Inter-shop payable','financing'),
      ('loans','2100','Loans payable','financing'),
      ('partnerCapital','3000','Partner capital','financing'),
      ('retainedEarnings','3100','Retained earnings','nonCash'),
      ('currentYearProfitLoss','3200','Current-year P&L','nonCash'),
      ('salesRevenue','4000','Sales revenue','operating'),
      ('cogs','5000','COGS','operating'),
      ('operatingExpenses','6000','Operating expenses','operating'),
      ('creditWaiver','6200','Credit Waiver','nonCash'),
      ('otherIncome','7000','Other income','operating')
    ) as m(source_key,code,label,cf)
    join public.chart_of_accounts c
      on c."shopId"=p_shop_id and c.code=m.code
  on conflict ("shopId","sourceType","sourceId") do nothing;

  if p_template = 'barakahu' then
    for r in
      select * from (values
        ('3010','Partner Capital — Talha (40%)','Talha'),
        ('3020','Partner Capital — Maaz (40%)','Maaz'),
        ('3030','Partner Capital — Bahram (20%)','Bahram')
      ) as t(code,name,person)
    loop
      insert into public.chart_of_accounts (
        id,"shopId",code,name,statement,section,"accountClass","normalBalance",
        "counterpartyType","counterpartyName","cashFlowCategory","isSystem","sortOrder","createdBy")
      values ('coa:'||p_shop_id::text||':'||r.code,p_shop_id,r.code,r.name,
              'balanceSheet','equity','Partner Capital','credit','partner',r.person,
              'financing',true,r.code::integer,auth.uid()::text)
      on conflict ("shopId",code) do nothing;
    end loop;
    for r in
      select * from (values
        ('2110','Loan Payable — Basit','Basit'),
        ('2120','Loan Payable — AbdurRafay','AbdurRafay'),
        ('2040','Accounts Payable — Zain (Vendor)','Zain'),
        ('2140','Loan Payable — Arslan','Arslan'),
        ('2150','Loan Payable — Ahmer','Ahmer'),
        ('2160','Loan Payable — Fawad Bhai','Fawad Bhai')
      ) as t(code,name,person)
    loop
      insert into public.chart_of_accounts (
        id,"shopId",code,name,statement,section,"accountClass","normalBalance",
        "counterpartyType","counterpartyName","cashFlowCategory","isSystem","sortOrder","createdBy")
      values ('coa:'||p_shop_id::text||':'||r.code,p_shop_id,r.code,r.name,
              'balanceSheet','nonCurrentLiabilities','Loan','credit','loan',r.person,
              'financing',true,r.code::integer,auth.uid()::text)
      on conflict ("shopId",code) do nothing;
    end loop;
    update public.chart_of_accounts
       set section='currentLiabilities',"accountClass"='Accounts Payable',
           "counterpartyType"='vendor',"cashFlowCategory"='operating'
     where "shopId"=p_shop_id and code='2040';
    -- Map deterministic Barakahu opening entries / partners to COA.
    insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel","cashFlowCategory","createdBy")
    select 'coamap:'||p_shop_id::text||':opening:'||m.entry_key, p_shop_id, c.id,
           'openingEntry', 'bs-opening:'||p_shop_id::text||':'||m.entry_key,
           m.label, 'financing', auth.uid()::text
      from (values
        ('loan-basit','2110','Basit loan'),('loan-abdurrafay','2120','AbdurRafay loan'),
        ('loan-zain','2040','Zain vendor payable'),('loan-arslan','2140','Arslan loan'),
        ('loan-ahmer','2150','Ahmer loan'),('loan-fawad','2160','Fawad Bhai loan')
      ) as m(entry_key,code,label)
      join public.chart_of_accounts c on c."shopId"=p_shop_id and c.code=m.code
    on conflict ("shopId","sourceType","sourceId") do nothing;
    insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel","cashFlowCategory","createdBy")
    select 'coamap:'||p_shop_id::text||':partner:'||m.person_key, p_shop_id, c.id,
           'partner', 'bs-partner:'||p_shop_id::text||':'||m.person_key,
           m.label, 'financing', auth.uid()::text
      from (values
        ('talha','3010','Talha 40%'),('maaz','3020','Maaz 40%'),('bahram','3030','Bahram 20%')
      ) as m(person_key,code,label)
      join public.chart_of_accounts c on c."shopId"=p_shop_id and c.code=m.code
    on conflict ("shopId","sourceType","sourceId") do nothing;
  end if;

  if p_template = 'hostelcity' then
    -- Classification options for the editable Hostelcity draft.
    -- Defaults confirmed by user: AbdurRafay and Talha are term loans.
    for r in
      select * from (values
        ('2041','Accounts Payable — AbdurRafay (Vendor)','currentLiabilities','Accounts Payable','vendor','AbdurRafay','operating'),
        ('2170','Loan Payable — AbdurRafay','nonCurrentLiabilities','Loan','loan','AbdurRafay','financing'),
        ('2180','Loan Payable — Talha','nonCurrentLiabilities','Loan','loan','Talha','financing'),
        ('3010','Partner Capital — Talha (50%)','equity','Partner Capital','partner','Talha','financing'),
        ('3020','Partner Capital — Basit (25%)','equity','Partner Capital','partner','Basit','financing'),
        ('3030','Partner Capital — Maaz (25%)','equity','Partner Capital','partner','Maaz','financing'),
        ('3040','Partner Current Account — Talha','equity','Partner Current Account','partner','Talha','financing')
      ) as t(code,name,section,account_class,counterparty_type,person,cf)
    loop
      insert into public.chart_of_accounts (
        id,"shopId",code,name,statement,section,"accountClass","normalBalance",
        "counterpartyType","counterpartyName","cashFlowCategory","isSystem","sortOrder","createdBy")
      values ('coa:'||p_shop_id::text||':'||r.code,p_shop_id,r.code,r.name,
              'balanceSheet',r.section,r.account_class,'credit',r.counterparty_type,r.person,
              r.cf,true,r.code::integer,auth.uid()::text)
      on conflict ("shopId",code) do nothing;
    end loop;
    -- Map deterministic Hostelcity draft entries to whichever
    -- classification account code the admin selected before import.
    insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel","cashFlowCategory","createdBy")
    select 'coamap:'||p_shop_id::text||':opening:'||e.id, p_shop_id, c.id,
           'openingEntry', e.id,
           concat_ws(' — ', e."accountName", e."counterpartyName"),
           case when e."accountType" in ('vendorPayable','securityDeposit','fixedAsset')
                then 'investing' else 'financing' end,
           auth.uid()::text
      from public.balance_sheet_opening_entries e
      join public.chart_of_accounts c
        on c."shopId"=p_shop_id and c.code=e."accountCode"
     where e."shopId"=p_shop_id
       and e.id in (
         'bs-opening:'||p_shop_id::text||':hostelcity-partner-capital-talha',
         'bs-opening:'||p_shop_id::text||':hostelcity-partner-capital-basit',
         'bs-opening:'||p_shop_id::text||':hostelcity-partner-capital-maaz',
         'bs-opening:'||p_shop_id::text||':hostelcity-security-deposit',
         'bs-opening:'||p_shop_id::text||':hostelcity-fixed-assets',
         'bs-opening:'||p_shop_id::text||':hostelcity-abdurrafay-payable',
         'bs-opening:'||p_shop_id::text||':hostelcity-talha-ledger')
    on conflict ("shopId","sourceType","sourceId") do update
      set "coaId"=excluded."coaId", "sourceLabel"=excluded."sourceLabel",
          "cashFlowCategory"=excluded."cashFlowCategory", "isActive"=true,
          "updatedAt"=now();
    insert into public.coa_mappings (id,"shopId","coaId","sourceType","sourceId","sourceLabel","cashFlowCategory","createdBy")
    select 'coamap:'||p_shop_id::text||':partner:'||m.person_key, p_shop_id, c.id,
           'partner', 'bs-partner:'||p_shop_id::text||':'||m.person_key,
           m.label, 'financing', auth.uid()::text
      from (values
        ('talha','3010','Talha 50%'),('basit','3020','Basit 25%'),
        ('maaz','3030','Maaz 25%')
      ) as m(person_key,code,label)
      join public.chart_of_accounts c on c."shopId"=p_shop_id and c.code=m.code
    on conflict ("shopId","sourceType","sourceId") do nothing;
  end if;
  return jsonb_build_object('status','applied','seededAccounts',v_count,'template',p_template);
end $$;
revoke all on function public.apply_chart_of_accounts_seed(uuid,text) from public, anon;
grant execute on function public.apply_chart_of_accounts_seed(uuid,text) to authenticated;


-- Pay bill/expense via liability --------------------------------------
-- Someone else pays: bill/expense is paid, liability increases, no
-- Shop Cash/Online/Askari finance cash leg. Admin only.
alter table public.expenses add column if not exists "liabilityChargeId" text;
alter table public.expenses add column if not exists "liabilitySourceLabel" text;
alter table public.bill_payments add column if not exists "liabilityChargeId" text;
alter table public.bill_payments add column if not exists "liabilitySourceLabel" text;

create table if not exists public.liability_charges (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  "sourceType"      text not null check ("sourceType" in
                      ('financeAccount','openingEntry','coaAccount','person','fundAddition')),
  "sourceId"        text not null,
  "sourceLabel"     text not null,
  "relatedType"     text not null check ("relatedType" in ('billPayment','expense')),
  "relatedId"       text not null,
  "relatedLabel"    text,
  amount            numeric not null check (amount > 0 and amount = trunc(amount)),
  "chargeDate"      timestamptz not null default now(),
  reference         text,
  note              text,
  "cashFlowCategory" text not null default 'operating'
                      check ("cashFlowCategory" in ('operating','investing')),
  status            text not null default 'posted' check (status in ('posted','reversed')),
  revision          integer not null default 1,
  "actorName"       text,
  "createdBy"       text,
  "reversedAt"      timestamptz,
  "reverseReason"   text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now(),
  unique ("shopId", "relatedType", "relatedId")
);
create index if not exists liability_charges_shop_idx
  on public.liability_charges ("shopId", status, "chargeDate" desc);
create index if not exists liability_charges_source_idx
  on public.liability_charges ("shopId", "sourceType", "sourceId", status);

alter table public.liability_charges enable row level security;
drop policy if exists liability_charges_select on public.liability_charges;
create policy liability_charges_select on public.liability_charges
  for select using (private.is_shop_member("shopId") and not private.is_cashier()
                    and private.legacy_is_shop_admin("shopId"));
revoke all on table public.liability_charges from public, anon;
grant select on table public.liability_charges to authenticated;

create or replace function private.liability_source_label(
  p_shop uuid, p_source_type text, p_source_id text, p_source_label text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_label text;
begin
  perform private.balance_sheet_admin(p_shop);
  if p_source_type = 'financeAccount' then
    select name into v_label from public.finance_accounts
     where id=p_source_id and "ownerShopId"=p_shop
       and "accountClass"='currentLiability' and not "isArchived";
  elsif p_source_type = 'openingEntry' then
    select concat_ws(' — ', "accountName", "counterpartyName") into v_label
      from public.balance_sheet_opening_entries
     where id=p_source_id and "shopId"=p_shop and status='posted'
       and section in ('currentLiabilities','nonCurrentLiabilities');
  elsif p_source_type = 'coaAccount' then
    select code || ' ' || name into v_label from public.chart_of_accounts
     where id=p_source_id and "shopId"=p_shop and "isActive"
       and statement='balanceSheet'
       and section in ('currentLiabilities','nonCurrentLiabilities');
  elsif p_source_type = 'fundAddition' then
    select concat_ws(' — ', "sourceType", "sourceName") into v_label
      from public.fund_additions
     where id=p_source_id and "shopId"=p_shop and status='posted'
       and "sourceType" in ('loanReceived','customerAdvance','other');
  elsif p_source_type = 'person' then
    v_label := nullif(btrim(coalesce(p_source_label, p_source_id)), '');
  else
    raise exception 'Unknown liability source type.' using errcode='22023';
  end if;
  if coalesce(btrim(v_label),'')='' then
    raise exception 'Liability account/person not found in this shop.' using errcode='22023';
  end if;
  return v_label;
end $$;
revoke all on function private.liability_source_label(uuid,text,text,text)
  from public, anon, authenticated;

create or replace function private.liability_charge_apply(
  p_row public.liability_charges, p_sign integer, p_suffix text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_acc public.finance_accounts%rowtype;
begin
  if p_row."sourceType" <> 'financeAccount' then return; end if;
  select * into v_acc from public.finance_accounts where id=p_row."sourceId";
  if not found then return; end if;
  -- Liability account only: charge = out (balance more negative =
  -- owed increases); reversal = in. No cash/online account leg.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId",type,direction,amount,description,
    notes,"referenceId","referenceType","actorName","actorRole","createdBy",
    "occurredAt","createdAt","updatedAt")
  values (
    'liabcharge:'||p_row.id||':'||p_suffix, p_row."shopId", v_acc."ownerShopId",
    p_row."sourceId", 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end, p_row.amount,
    'Paid via liability — '||coalesce(p_row."relatedLabel",p_row."relatedId"),
    concat_ws(' · ', p_row.reference, p_row.note, 'No shop cash effect'),
    p_row.id, 'liabilityPayment', coalesce(p_row."actorName",'Admin'), 'admin',
    auth.uid()::text, p_row."chargeDate", now(), now())
  on conflict (id) do nothing;
end $$;
revoke all on function private.liability_charge_apply(public.liability_charges,integer,text)
  from public, anon, authenticated;

create or replace function private.create_liability_charge(
  p_id text, p_shop uuid, p_source_type text, p_source_id text,
  p_source_label text, p_related_type text, p_related_id text,
  p_related_label text, p_amount numeric, p_date timestamptz,
  p_reference text, p_note text, p_cash_flow_category text)
returns public.liability_charges
language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.liability_charges%rowtype; v_label text;
begin
  select * into v_row from public.liability_charges where id=p_id;
  if found then return v_row; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Liability charge amount must be whole rupees above zero.' using errcode='22023';
  end if;
  v_label := private.liability_source_label(p_shop,p_source_type,p_source_id,p_source_label);
  insert into public.liability_charges (
    id,"shopId","sourceType","sourceId","sourceLabel","relatedType","relatedId",
    "relatedLabel",amount,"chargeDate",reference,note,"cashFlowCategory",
    "actorName","createdBy")
  values (p_id,p_shop,p_source_type,
          case when p_source_type='person'
               then lower(regexp_replace(v_label,'[^a-zA-Z0-9]+','-','g'))
               else p_source_id end,
          v_label,p_related_type,p_related_id,p_related_label,p_amount,
          coalesce(p_date,now()),nullif(btrim(coalesce(p_reference,'')),''),
          nullif(btrim(coalesce(p_note,'')),''),
          case when p_cash_flow_category='investing' then 'investing' else 'operating' end,
          private.balance_sheet_actor(),auth.uid()::text)
  returning * into v_row;
  perform private.liability_charge_apply(v_row,1,'r1');
  return v_row;
end $$;
revoke all on function private.create_liability_charge(text,uuid,text,text,text,text,text,text,numeric,timestamptz,text,text,text)
  from public, anon, authenticated;

create or replace function private.reverse_liability_charge_for(
  p_shop uuid, p_related_type text, p_related_id text, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.liability_charges%rowtype;
begin
  select * into v_row from public.liability_charges
   where "shopId"=p_shop and "relatedType"=p_related_type
     and "relatedId"=p_related_id and status='posted' for update;
  if not found then return; end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('liability_charges',v_row.id,p_shop,to_jsonb(v_row),auth.uid(),
          coalesce(p_reason,'liability charge reversed'));
  perform private.liability_charge_apply(v_row,-1,'reverse-r'||v_row.revision::text);
  update public.liability_charges set status='reversed',"reversedAt"=now(),
    "reverseReason"=p_reason,"updatedAt"=now() where id=v_row.id;
end $$;
revoke all on function private.reverse_liability_charge_for(uuid,text,text,text)
  from public, anon, authenticated;

-- Outstanding now includes charges (except finance account, whose
-- balance already includes them).
create or replace function private.liability_outstanding(
  p_shop uuid, p_target_type text, p_target_id text,
  p_exclude_payment_id text default null)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare v_base numeric; v_paid numeric; v_charges numeric;
begin
  if p_target_type = 'openingEntry' then
    select amount into v_base from public.balance_sheet_opening_entries
     where id=p_target_id and "shopId"=p_shop and status='posted'
       and section in ('currentLiabilities','nonCurrentLiabilities');
  elsif p_target_type = 'financeAccount' then
    select -balance into v_base from public.finance_accounts
     where id=p_target_id and "ownerShopId"=p_shop
       and "accountClass"='currentLiability' and not "isArchived";
    return v_base;
  elsif p_target_type = 'fundAddition' then
    select amount into v_base from public.fund_additions
     where id=p_target_id and "shopId"=p_shop and status='posted'
       and "sourceType" in ('loanReceived','customerAdvance','other');
  elsif p_target_type in ('coaAccount','person') then
    v_base := coalesce((select "openingBalance" from public.chart_of_accounts
                         where id=p_target_id and "shopId"=p_shop),0);
  elsif p_target_type = 'customerAdvance' then
    select -"creditBalance" into v_base from public.customers
     where id=p_target_id and "shopId"=p_shop and "creditBalance"<0;
    return v_base;
  else
    raise exception 'Unknown liability target type.' using errcode='22023';
  end if;
  if v_base is null then return null; end if;
  select coalesce(sum(amount),0) into v_paid from public.liability_payments
   where "shopId"=p_shop and "targetType"=p_target_type
     and "targetId"=p_target_id and status='posted'
     and (p_exclude_payment_id is null or id<>p_exclude_payment_id);
  select coalesce(sum(amount),0) into v_charges from public.liability_charges
   where "shopId"=p_shop and "sourceType"=p_target_type
     and "sourceId"=p_target_id and status='posted';
  return round((v_base + v_charges - v_paid)*100)/100;
end $$;

-- Allow Pay Liability to coa/person charge targets.
alter table public.liability_payments drop constraint if exists liability_payments_targetType_check;
do $$
declare v_name text;
begin
  for v_name in select conname from pg_catalog.pg_constraint
   where conrelid='public.liability_payments'::regclass and contype='c'
     and pg_catalog.pg_get_constraintdef(oid) like '%targetType%'
  loop execute format('alter table public.liability_payments drop constraint %I',v_name); end loop;
  alter table public.liability_payments add constraint liability_payments_target_type_check
    check ("targetType" in ('openingEntry','financeAccount','fundAddition',
                            'customerAdvance','coaAccount','person'));
end $$;

create or replace function public.pay_bill_via_liability(
  p_payment_id text, p_shop_id uuid, p_bill_id text, p_amount numeric,
  p_source_type text, p_source_id text, p_source_label text default null,
  p_payment_date timestamptz default now(), p_reference text default null,
  p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_bill public.bills%rowtype; v_vendor text; v_charge public.liability_charges%rowtype;
        v_new_paid numeric; v_status text;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if exists (select 1 from public.bill_payments where id=p_payment_id) then
    return jsonb_build_object('status','duplicate','paymentId',p_payment_id);
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>trunc(p_amount) then
    raise exception 'Payment amount must be whole rupees above zero.' using errcode='22023';
  end if;
  select * into v_bill from public.bills
   where id=p_bill_id and "shopId"=p_shop_id for update;
  if not found then raise exception 'Bill not found in this shop.' using errcode='22023'; end if;
  if v_bill.status='void' then raise exception 'This bill is void.' using errcode='22023'; end if;
  if p_amount > v_bill.amount - v_bill."amountPaid" then
    raise exception 'Payment is more than the bill balance (Rs %).',
      (v_bill.amount-v_bill."amountPaid") using errcode='22023';
  end if;
  select name into v_vendor from public.vendors where id=v_bill."vendorId";
  v_charge := private.create_liability_charge(
    'liabcharge:'||p_payment_id,p_shop_id,p_source_type,p_source_id,p_source_label,
    'billPayment',p_payment_id,
    'Bill '||coalesce(v_vendor,'vendor')||' — '||coalesce(nullif(btrim(v_bill.description),''),v_bill.category),
    p_amount,coalesce(p_payment_date,now()),p_reference,p_note,
    case when v_bill.kind='inventory' then 'operating' else 'operating' end);
  insert into public.bill_payments (
    id,"shopId","billId","vendorId",amount,"paidFromAccountId",
    "financeTransactionId","paymentDate","actorName","actorRole","createdBy",
    "liabilityChargeId","liabilitySourceLabel")
  values (p_payment_id,p_shop_id,p_bill_id,v_bill."vendorId",p_amount,
          case when p_source_type='financeAccount' then p_source_id else null end,
          null,coalesce(p_payment_date,now()),private.balance_sheet_actor(),
          'admin',auth.uid()::text,v_charge.id,v_charge."sourceLabel");
  v_new_paid := v_bill."amountPaid" + p_amount;
  v_status := case when v_new_paid>=v_bill.amount then 'paid' else 'partly_paid' end;
  update public.bills set "amountPaid"=v_new_paid,status=v_status,"updatedAt"=now()
   where id=p_bill_id;
  return jsonb_build_object('status','applied','paymentId',p_payment_id,
    'billStatus',v_status,'balance',v_bill.amount-v_new_paid,
    'liabilityCharge',to_jsonb(v_charge));
end $$;
revoke all on function public.pay_bill_via_liability(text,uuid,text,numeric,text,text,text,timestamptz,text,text)
  from public, anon;
grant execute on function public.pay_bill_via_liability(text,uuid,text,numeric,text,text,text,timestamptz,text,text)
  to authenticated;

create or replace function public.create_expense_via_liability(
  p_expense_id text, p_shop_id uuid, p_category text, p_description text,
  p_amount numeric, p_expense_date timestamptz, p_vendor_id text,
  p_source_type text, p_source_id text, p_source_label text default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_charge public.liability_charges%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if exists (select 1 from public.expenses where id=p_expense_id) then
    return jsonb_build_object('status','duplicate','expenseId',p_expense_id);
  end if;
  if p_amount is null or p_amount<=0 or p_amount<>trunc(p_amount) then
    raise exception 'Expense amount must be whole rupees above zero.' using errcode='22023';
  end if;
  if p_vendor_id is not null and not exists (
    select 1 from public.vendors where id=p_vendor_id and "shopId"=p_shop_id and "isActive") then
    raise exception 'Vendor not found in this shop.' using errcode='22023';
  end if;
  insert into public.expenses (
    id,"shopId",category,description,amount,"expenseDate","paidFromAccountId",
    "vendorId","createdAtClient","createdAt","updatedAt","actorName","actorRole","createdBy")
  values (p_expense_id,p_shop_id,
    coalesce(nullif(btrim(coalesce(p_category,'')),''),'General'),
    coalesce(nullif(btrim(coalesce(p_description,'')),''),'Expense'),
    p_amount,coalesce(p_expense_date,now()),null,p_vendor_id,
    to_char(coalesce(p_expense_date,now()) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(),now(),private.balance_sheet_actor(),'admin',auth.uid()::text);
  v_charge := private.create_liability_charge(
    'liabcharge:'||p_expense_id,p_shop_id,p_source_type,p_source_id,p_source_label,
    'expense',p_expense_id,
    coalesce(nullif(btrim(coalesce(p_description,'')),''),p_category),
    p_amount,coalesce(p_expense_date,now()),p_reference,p_note,'operating');
  update public.expenses set "liabilityChargeId"=v_charge.id,
    "liabilitySourceLabel"=v_charge."sourceLabel" where id=p_expense_id;
  return jsonb_build_object('status','applied','expenseId',p_expense_id,
                            'liabilityCharge',to_jsonb(v_charge));
end $$;
revoke all on function public.create_expense_via_liability(text,uuid,text,text,numeric,timestamptz,text,text,text,text,text,text)
  from public, anon;
grant execute on function public.create_expense_via_liability(text,uuid,text,text,numeric,timestamptz,text,text,text,text,text,text)
  to authenticated;

-- Reversal/edit/delete propagation for charges.
create or replace function private.liability_charge_bill_payment_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old."reversedAt" is null and new."reversedAt" is not null then
    perform private.reverse_liability_charge_for(
      new."shopId",'billPayment',new.id,'bill payment reversed');
  end if;
  return new;
end $$;
drop trigger if exists liability_charge_bill_payment on public.bill_payments;
create trigger liability_charge_bill_payment
  after update of "reversedAt" on public.bill_payments
  for each row execute function private.liability_charge_bill_payment_trigger();

create or replace function private.liability_charge_expense_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_charge public.liability_charges%rowtype;
begin
  if tg_op='DELETE' then
    perform private.reverse_liability_charge_for(
      old."shopId",'expense',old.id,'expense deleted');
    return old;
  end if;
  select * into v_charge from public.liability_charges
   where "shopId"=new."shopId" and "relatedType"='expense'
     and "relatedId"=new.id and status='posted' for update;
  if not found then return new; end if;
  if new."paidFromAccountId" is not null then
    perform private.reverse_liability_charge_for(
      new."shopId",'expense',new.id,'expense edited to cash/online paid-from');
    update public.expenses set "liabilityChargeId"=null,"liabilitySourceLabel"=null
     where id=new.id;
  elsif new.amount <> v_charge.amount then
    perform private.liability_charge_apply(v_charge,-1,'edit-undo-r'||v_charge.revision::text);
    update public.liability_charges set amount=new.amount,revision=revision+1,
      "chargeDate"=coalesce(new."expenseDate","chargeDate"),"updatedAt"=now()
     where id=v_charge.id returning * into v_charge;
    perform private.liability_charge_apply(v_charge,1,'edit-r'||v_charge.revision::text);
  end if;
  return new;
end $$;
drop trigger if exists liability_charge_expense_update on public.expenses;
create trigger liability_charge_expense_update
  after update of amount,"paidFromAccountId","expenseDate" on public.expenses
  for each row execute function private.liability_charge_expense_trigger();
drop trigger if exists liability_charge_expense_delete on public.expenses;
create trigger liability_charge_expense_delete
  before delete on public.expenses
  for each row execute function private.liability_charge_expense_trigger();


-- Inventory expense via liability + liability-aware edit
create or replace function public.record_inventory_expense_via_liability(
  p_expense_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text,
  p_expense_date timestamptz, p_items jsonb,
  p_source_type text, p_source_id text, p_source_label text default null,
  p_reference text default null, p_note text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text;
  v_exp_date timestamptz := coalesce(p_expense_date, now());
  v_total numeric := 0;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_unit_price numeric; v_line numeric;
  v_liquid boolean; v_size numeric; v_stock_add numeric;
  v_before numeric; v_old_cost numeric; v_new_cost numeric;
  v_vendor_name text; v_description text; v_charge public.liability_charges%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_expense_id), '') = '' then
    raise exception 'Expense id is required.' using errcode = '22023';
  end if;
  -- Idempotent retry: same expense id changes nothing a second time.
  if exists (select 1 from public.expenses where id = p_expense_id) then
    return jsonb_build_object('status', 'duplicate', 'expenseId', p_expense_id);
  end if;
  -- Vendor is required for an inventory purchase.
  select name into v_vendor_name from public.vendors
   where id = p_vendor_id and "shopId" = p_shop_id and "isActive";
  if not found then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'An inventory expense needs at least one item.' using errcode = '22023';
  end if;
  if v_exp_date > now() + interval '10 minutes' then v_exp_date := now(); end if;

  -- Validate liability source before stock moves; no cash account.
  perform private.liability_source_label(p_shop_id,p_source_type,p_source_id,p_source_label);
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  -- Validate + total first, lock products in id order (as sales do).
  perform 1 from public.products pr
   where pr."shopId" = p_shop_id
     and pr.id in (select distinct i->>'productId' from jsonb_array_elements(p_items) i)
   order by pr.id for update;
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_units := (v_item->>'units')::numeric;
    v_unit_price := (v_item->>'unitPrice')::numeric;
    if v_units is null or v_units <= 0 or v_unit_price is null or v_unit_price < 0 then
      raise exception 'Each item needs units above 0 and a unit price.' using errcode = '22023';
    end if;
    select * into v_product from public.products
     where id = v_item->>'productId' and "shopId" = p_shop_id;
    if not found or (to_jsonb(v_product) ->> 'deletedAt') is not null then
      raise exception 'Product not found in this shop. Add new products in Products first.'
        using errcode = '22023';
    end if;
    if lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid'
       and v_units <> trunc(v_units) then
      raise exception 'E-liquid units are whole sealed bottles.' using errcode = '22023';
    end if;
    v_total := v_total + round(v_units * v_unit_price, 2);
  end loop;
  if v_total <= 0 or v_total <> trunc(v_total)
     or v_total >= 1000000000000 then
    raise exception 'Inventory expense total must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;

  v_description := coalesce(nullif(btrim(coalesce(p_description, '')), ''),
                            'Inventory purchase from ' || v_vendor_name);

  insert into public.expenses (
    id, "shopId", category, description, amount, "expenseDate",
    "paidFromAccountId", "vendorId", "createdAtClient", "createdAt",
    "updatedAt", "actorName", "actorRole", "createdBy")
  values (
    p_expense_id, p_shop_id,
    coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
    v_description, v_total, v_exp_date, null, p_vendor_id,
    to_char(v_exp_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(), now(), coalesce(v_actor_name, 'System'),
    coalesce(v_actor_role, 'admin'), v_uid::text);

  -- Stock + weighted-average cost, identical to create_bill inventory.
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_units := (v_item->>'units')::numeric;
    v_unit_price := (v_item->>'unitPrice')::numeric;
    v_line := round(v_units * v_unit_price, 2);
    select * into v_product from public.products
     where id = v_item->>'productId' and "shopId" = p_shop_id;
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_size := case when v_liquid
                   then nullif(regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g'), '')::numeric
              end;
    if v_liquid and (v_size is null or v_size <= 0) then
      raise exception 'E-liquid product "%" has no bottle size. Fix it in Products first.',
        v_product.name using errcode = '22023';
    end if;
    v_stock_add := case when v_liquid then v_units * v_size else v_units end;
    v_before := greatest(coalesce(v_product."stockQuantity", 0), 0);
    if v_liquid then
      v_old_cost := case when coalesce(v_product."unitCostPerMl", 0) > 0
                         then v_product."unitCostPerMl"
                         else greatest(coalesce(v_product."costPrice", 0), 0) / v_size end;
      v_new_cost := (v_before * (case when v_old_cost > 0 then v_old_cost
                                      else v_unit_price / v_size end)
                     + v_stock_add * (v_unit_price / v_size))
                    / (v_before + v_stock_add);
      update public.products
         set "stockQuantity" = v_before + v_stock_add,
             "unitCostPerMl" = round(v_new_cost, 4),
             "costPrice" = round(v_new_cost * v_size, 2),
             "updatedAt" = now()
       where id = v_product.id and "shopId" = p_shop_id;
      insert into public.bottles
        (id, "productId", "shopId", "bottleSize", "remainingMl", status, "createdAt", "updatedAt")
      select gen_random_uuid()::text, v_product.id, p_shop_id, v_size, v_size,
             'closed', now(), now()
        from generate_series(1, v_units::integer);
    else
      v_old_cost := greatest(coalesce(v_product."costPrice", 0), 0);
      v_new_cost := (v_before * (case when v_old_cost > 0 then v_old_cost else v_unit_price end)
                     + v_units * v_unit_price) / (v_before + v_units);
      update public.products
         set "stockQuantity" = v_before + v_stock_add,
             "costPrice" = round(v_new_cost, 2),
             "updatedAt" = now()
       where id = v_product.id and "shopId" = p_shop_id;
    end if;

    insert into public.expense_items
      (id, "shopId", "expenseId", "productId", "productName", units, "unitPrice", "lineTotal")
    values (gen_random_uuid()::text, p_shop_id, p_expense_id, v_product.id,
            v_product.name, v_units, v_unit_price, v_line);

    insert into public.inventory_logs (
      id, "shopId", "productId", "productName", type, action,
      "quantityChange", "previousStock", "newStock", change, "mlChange", "newStockMl",
      reason, notes, "actorName", "userName", "actorRole",
      "createdAtClient", "createdAt", "createdBy")
    values (
      gen_random_uuid()::text, p_shop_id, v_product.id, v_product.name,
      'purchase', 'purchase', v_units, v_before, v_before + v_stock_add, v_stock_add,
      case when v_liquid then v_stock_add end,
      case when v_liquid then v_before + v_stock_add end,
      left('Paid inventory purchase from ' || v_vendor_name, 200),
      left('Expense ' || p_expense_id || ': ' || v_units || ' unit(s) x Rs ' || v_unit_price, 1000),
      coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), v_uid::text);
  end loop;

  v_charge := private.create_liability_charge(
    'liabcharge:'||p_expense_id,p_shop_id,p_source_type,p_source_id,p_source_label,
    'expense',p_expense_id,v_description,v_total,v_exp_date,
    p_reference,p_note,'operating');
  update public.expenses set "liabilityChargeId"=v_charge.id,
    "liabilitySourceLabel"=v_charge."sourceLabel" where id=p_expense_id;
  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id,
                            'amount', v_total, 'liabilityCharge', to_jsonb(v_charge));
end $$;


revoke all on function public.record_inventory_expense_via_liability(text,uuid,text,text,text,timestamptz,jsonb,text,text,text,text,text) from public, anon;
grant execute on function public.record_inventory_expense_via_liability(text,uuid,text,text,text,timestamptz,jsonb,text,text,text,text,text) to authenticated;

create or replace function public.update_paid_inventory_expense(
  p_expense_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text,
  p_expense_date timestamptz, p_account_id text, p_items jsonb,
  p_edit_id text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_old public.expenses%rowtype;
  v_acc_old public.finance_accounts%rowtype;
  v_acc_new public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text;
  v_exp_date timestamptz := coalesce(p_expense_date, now());
  v_vendor_name text; v_description text;
  v_new_total numeric := 0;
  v_target_acc text;
  v_ledger_changed boolean;
  v_old_items jsonb; v_applied jsonb; v_line jsonb;
  v_edit_key text := coalesce(nullif(btrim(coalesce(p_edit_id, '')), ''),
                              gen_random_uuid()::text);
  v_snapshot_reason text := 'inventory expense edit (before):' || v_edit_key;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit inventory purchase expenses.'
      using errcode = '42501';
  end if;
  select * into v_old from public.expenses
   where id = p_expense_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'expenseId', p_expense_id);
  end if;
  if exists (select 1 from private.deleted_rows
              where "table" = 'expenses' and "rowId" = p_expense_id
                and reason = v_snapshot_reason) then
    return jsonb_build_object('status', 'duplicate', 'expenseId', p_expense_id);
  end if;
  if not exists (select 1 from public.expense_items where "expenseId" = p_expense_id) then
    raise exception 'This expense has no inventory items. Edit it as a simple expense instead.'
      using errcode = '22023';
  end if;

  select name into v_vendor_name from public.vendors
   where id = p_vendor_id and "shopId" = p_shop_id
     and ("isActive" or id = v_old."vendorId");
  if not found then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'An inventory expense needs at least one item.' using errcode = '22023';
  end if;
  select coalesce(sum(round(((i->>'units')::numeric) * ((i->>'unitPrice')::numeric), 2)), 0)
    into v_new_total
    from jsonb_array_elements(p_items) i;
  if v_new_total <= 0 or v_new_total <> trunc(v_new_total)
     or v_new_total >= 1000000000000 then
    raise exception 'Inventory expense total must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;
  if v_exp_date > now() + interval '10 minutes' then v_exp_date := now(); end if;

  -- Null account = keep liability paid-from (charge trigger adjusts
  -- amount) or non-cash expense. Cash account reverses charge.
  v_target_acc := nullif(btrim(coalesce(p_account_id, '')), '');
  v_ledger_changed := v_old.amount <> v_new_total
                      or v_old."paidFromAccountId" is distinct from v_target_acc;
  if v_ledger_changed and v_target_acc is not null then
    v_acc_new := private.finance_check_write_account(p_shop_id, v_target_acc);
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  v_description := coalesce(nullif(btrim(coalesce(p_description, '')), ''),
                            'Inventory purchase from ' || v_vendor_name);

  select coalesce(jsonb_agg(to_jsonb(ei) order by ei."createdAt"), '[]'::jsonb)
    into v_old_items
    from public.expense_items ei where ei."expenseId" = p_expense_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('expenses', v_old.id, p_shop_id,
          jsonb_build_object('expense', to_jsonb(v_old), 'items', v_old_items),
          v_uid, private.client_build(), v_snapshot_reason);

  -- Stock: reverse old lines (blocks naming product if sold/opened),
  -- then apply new lines. One transaction.
  perform private.reverse_inventory_items(
    p_shop_id,
    (select coalesce(jsonb_agg(jsonb_build_object(
              'productId', agg."productId", 'productName', agg."productName",
              'units', agg.units, 'lineTotal', agg."lineTotal")), '[]'::jsonb)
       from (select "productId", max("productName") as "productName",
                    sum(units) as units, sum("lineTotal") as "lineTotal"
               from public.expense_items where "expenseId" = p_expense_id
              group by "productId") agg),
    'Inventory expense edited — old stock reversed',
    'Edited inventory expense ' || p_expense_id || ' from ' || v_vendor_name,
    'edit');
  delete from public.expense_items where "expenseId" = p_expense_id;
  v_applied := private.apply_inventory_items(
    p_shop_id, p_items,
    'Inventory expense edited — new stock applied',
    'Edited inventory expense ' || p_expense_id || ' from ' || v_vendor_name);
  v_new_total := (v_applied->>'total')::numeric;
  for v_line in select * from jsonb_array_elements(v_applied->'lines') loop
    insert into public.expense_items
      (id, "shopId", "expenseId", "productId", "productName", units, "unitPrice", "lineTotal")
    values (gen_random_uuid()::text, p_shop_id, p_expense_id,
            v_line->>'productId', v_line->>'productName',
            (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
            (v_line->>'lineTotal')::numeric);
  end loop;

  -- Money: refund old account, debit new account. History kept.
  if v_ledger_changed then
    if v_old."paidFromAccountId" is not null then
      perform 1 from public.finance_accounts
       where id = v_old."paidFromAccountId" for update;
      select * into v_acc_old from public.finance_accounts
       where id = v_old."paidFromAccountId";
      if found then
        insert into public.finance_transactions (
          id, "shopId", "ownerShopId", "accountId", type, direction, amount,
          category, "paidTo", description, notes, "referenceId", "referenceType",
          "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
        values (
          'edit-rev:' || v_edit_key,
          p_shop_id, v_acc_old."ownerShopId", v_old."paidFromAccountId",
          'expenseReversal', 'in', v_old.amount,
          v_old.category, v_vendor_name,
          'Inventory expense edited (reversed): ' || coalesce(v_old.description, v_old.category, ''),
          'Paid inventory expense ' || p_expense_id,
          p_expense_id, 'expenseReversal',
          coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
          v_uid::text, now(), now(), now())
        on conflict (id) do nothing;
      end if;
    end if;
    if v_target_acc is not null then
    perform 1 from public.finance_accounts where id = v_target_acc for update;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, "paidTo", description, notes, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
    values (
      'edit-new:' || v_edit_key,
      p_shop_id, v_acc_new."ownerShopId", v_target_acc,
      'expense', 'out', v_new_total,
      coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
      v_vendor_name, v_description,
      'Paid inventory expense ' || p_expense_id || ' (edited)',
      p_expense_id, 'expense',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, v_exp_date, now(), now())
    on conflict (id) do nothing;
    end if;
  end if;

  update public.expenses
     set category = coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
         description = v_description,
         amount = v_new_total,
         "expenseDate" = v_exp_date,
         "paidFromAccountId" = v_target_acc,
         "vendorId" = p_vendor_id,
         "actorName" = coalesce(v_actor_name, "actorName"),
         "actorRole" = coalesce(v_actor_role, "actorRole"),
         "updatedAt" = now()
   where id = p_expense_id and "shopId" = p_shop_id;

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id,
                            'amount', v_new_total);
end $$;


revoke all on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) from public, anon;
grant execute on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) to authenticated;

commit;
