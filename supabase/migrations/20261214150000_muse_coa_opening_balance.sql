-- Created by Muse (Sheru) — Muse SQL 21: COA opening balance entry
-- Status: Not run yet.
-- =====================================================================
-- Opening balances are entered only when creating/editing a Chart of
-- Accounts account. This RPC atomically:
--   * upserts the COA account;
--   * posts/updates one non-cash balance_sheet_opening_entries row;
--   * maps that opening entry (or loan) back to the COA account.
-- It never inserts finance_transactions and never changes cash, online,
-- Askari, sales, stock or customer balances.
--
-- Existing imported opening entries mapped to a COA account are updated
-- in place instead of creating a duplicate. Setting opening balance to
-- zero reverses the linked opening entry (audit snapshot kept).
-- Run after Muse SQL 19 and 20. Additive and rerun-safe.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.chart_of_accounts') is null
     or to_regclass('public.coa_mappings') is null
     or to_regclass('public.balance_sheet_opening_entries') is null
     or to_regprocedure('private.balance_sheet_admin(uuid)') is null
     or to_regprocedure('public.upsert_chart_account(text,uuid,text,text,text,text,text,text,text,text,text,uuid,text,numeric,text,boolean,integer,text)') is null
     or to_regprocedure('public.upsert_balance_sheet_opening_entry(text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text,jsonb)') is null
     or to_regprocedure('public.upsert_coa_mapping(text,uuid,text,text,text,text,text,text)') is null then
    raise exception 'apply Muse SQL 19 (and SQL 20) before Muse SQL 21';
  end if;
end $$;

alter table public.chart_of_accounts
  add column if not exists "openingDate" date,
  add column if not exists "openingEntryId" text;

create index if not exists chart_of_accounts_opening_entry_idx
  on public.chart_of_accounts ("shopId", "openingEntryId")
  where "openingEntryId" is not null;

create or replace function public.upsert_chart_account_with_opening(
  p_id text, p_shop_id uuid, p_code text, p_name text, p_statement text,
  p_section text, p_account_class text, p_normal_balance text,
  p_shop_scope text default 'shopOnly', p_counterparty_type text default null,
  p_counterparty_name text default null, p_counterparty_shop_id uuid default null,
  p_parent_id text default null, p_opening_balance numeric default 0,
  p_cash_flow_category text default 'operating', p_is_active boolean default true,
  p_sort_order integer default 0, p_note text default null,
  p_opening_date date default null,
  p_opening_counterparty_name text default null,
  p_opening_note text default null,
  p_opening_account_type text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_amount numeric := coalesce(p_opening_balance, 0);
  v_section text := case when p_section = 'nonCurrentAssets'
                         then 'fixedAssets' else p_section end;
  v_type text := nullif(btrim(coalesce(p_opening_account_type, '')), '');
  v_hay text := lower(concat_ws(' ', p_code, p_name, p_section,
                                p_account_class, p_counterparty_type));
  v_entry_id text;
  v_entry public.balance_sheet_opening_entries%rowtype;
  v_account jsonb;
  v_mapping jsonb;
  v_source_type text;
begin
  perform private.balance_sheet_admin(p_shop_id);

  if v_amount <> 0 then
    if p_statement <> 'balanceSheet' then
      raise exception 'Opening balance can only be added to a Balance Sheet account in Chart of Accounts.'
        using errcode = '22023';
    end if;
    if v_section not in ('currentAssets','fixedAssets','currentLiabilities',
                         'nonCurrentLiabilities','equity') then
      raise exception 'Opening balance account section must be a Balance Sheet section.'
        using errcode = '22023';
    end if;
    if p_opening_date is null then
      raise exception 'Opening balance date is required in Chart of Accounts.'
        using errcode = '22023';
    end if;
  end if;

  if v_type is null then
    v_type := case
      when v_hay ~ 'accumulated depreciation|contra asset' then 'accumulatedDepreciation'
      when v_hay ~ 'security deposit' then 'securityDeposit'
      when v_hay ~ 'partner drawings|drawings' then 'partnerDrawings'
      when v_hay ~ 'partner current' then 'partnerCurrentAccount'
      when v_hay ~ 'partner capital|owner capital' then 'partnerCapital'
      when v_hay ~ 'retained earnings' then 'retainedEarnings'
      when v_hay ~ 'customer advance' then 'customerAdvance'
      when v_hay ~ 'inter-shop receivable|inter shop receivable' then 'interShopReceivable'
      when v_hay ~ 'inter-shop payable|inter shop payable' then 'interShopPayable'
      when v_hay ~ 'accounts payable|vendor payable|trade payable' then 'vendorPayable'
      when v_hay ~ 'term loan|long-term loan|long term loan|loan payable|loans payable|loan' then 'loanPayable'
      when v_hay ~ 'accrued' then 'accruedLiability'
      when v_hay ~ 'prepaid' then 'prepaidExpense'
      when v_section = 'fixedAssets' then 'fixedAsset'
      when v_section in ('currentLiabilities','nonCurrentLiabilities') then 'otherLiability'
      when v_section = 'equity' then 'retainedEarnings'
      else 'otherAsset'
    end;
  end if;
  if v_type not in ('securityDeposit','fixedAsset','accumulatedDepreciation',
                    'loanPayable','vendorPayable','accruedLiability','otherAsset',
                    'otherLiability','retainedEarnings','partnerCapital',
                    'partnerCurrentAccount','partnerDrawings','interShopReceivable',
                    'interShopPayable','interShopReceivableAdjustment',
                    'interShopPayableAdjustment','prepaidExpense','accruedExpense',
                    'customerAdvance') then
    raise exception 'Invalid opening balance account type.' using errcode = '22023';
  end if;

  -- COA row first (existing validation/admin rules). openingBalance is
  -- retained as the account display value; the mapped opening entry is
  -- the Balance Sheet source, so calc must not count both.
  v_account := public.upsert_chart_account(
    p_id, p_shop_id, p_code, p_name, p_statement, p_section,
    p_account_class, p_normal_balance, p_shop_scope, p_counterparty_type,
    coalesce(nullif(btrim(coalesce(p_opening_counterparty_name,'')),''),
             p_counterparty_name),
    p_counterparty_shop_id, p_parent_id, v_amount, p_cash_flow_category,
    p_is_active, p_sort_order, p_note);

  -- Reuse, in order: explicit link, deterministic COA opening id, then
  -- an existing imported opening/loan entry mapped to this account.
  select nullif(c."openingEntryId", '') into v_entry_id
    from public.chart_of_accounts c
   where c.id = p_id and c."shopId" = p_shop_id;
  if v_entry_id is null and exists (
    select 1 from public.balance_sheet_opening_entries e
     where e.id = 'coa-opening:' || p_id and e."shopId" = p_shop_id
  ) then
    v_entry_id := 'coa-opening:' || p_id;
  end if;
  if v_entry_id is null then
    select e.id into v_entry_id
      from public.coa_mappings m
      join public.balance_sheet_opening_entries e
        on e.id = m."sourceId" and e."shopId" = p_shop_id
     where m."shopId" = p_shop_id and m."coaId" = p_id and m."isActive"
       and m."sourceType" in ('openingEntry','loan')
     order by case when e.status = 'posted' then 0 else 1 end, e."createdAt"
     limit 1;
  end if;
  v_entry_id := coalesce(v_entry_id, 'coa-opening:' || p_id);

  if v_amount = 0 then
    select * into v_entry
      from public.balance_sheet_opening_entries
     where id = v_entry_id and "shopId" = p_shop_id for update;
    if found and v_entry.status = 'posted' then
      perform public.reverse_balance_sheet_opening_entry(
        v_entry_id, p_shop_id,
        'Opening balance set to zero in Chart of Accounts');
      select * into v_entry
        from public.balance_sheet_opening_entries where id = v_entry_id;
    end if;
    update public.chart_of_accounts
       set "openingDate" = p_opening_date,
           "openingEntryId" = case when v_entry.id is null then null else v_entry_id end,
           "updatedAt" = now()
     where id = p_id and "shopId" = p_shop_id;
    return jsonb_build_object(
      'status','applied','account',v_account->'account',
      'openingEntry',case when v_entry.id is null then null else to_jsonb(v_entry) end,
      'financeEffect','none');
  end if;

  -- Preserve partner link / supporting ledger on an imported entry.
  select * into v_entry
    from public.balance_sheet_opening_entries
   where id = v_entry_id and "shopId" = p_shop_id for update;

  perform public.upsert_balance_sheet_opening_entry(
    v_entry_id, p_shop_id, btrim(p_code), btrim(p_name), v_section, v_type,
    v_amount, p_opening_date,
    coalesce(nullif(btrim(coalesce(p_opening_counterparty_name,'')),''),
             nullif(btrim(coalesce(p_counterparty_name,'')),''),
             v_entry."counterpartyName"),
    coalesce(p_counterparty_shop_id, v_entry."counterpartyShopId"),
    v_entry."partnerId",
    coalesce(nullif(btrim(coalesce(p_opening_note,'')),''),
             nullif(btrim(coalesce(p_note,'')),''),
             'Opening balance entered in Chart of Accounts'),
    'Chart of Accounts opening balance',
    coalesce(v_entry."ledgerEntries", '[]'::jsonb));

  v_source_type := case when v_type = 'loanPayable' then 'loan' else 'openingEntry' end;
  delete from public.coa_mappings
   where "shopId" = p_shop_id and "coaId" = p_id and "sourceId" = v_entry_id
     and "sourceType" in ('openingEntry','loan')
     and "sourceType" <> v_source_type;
  v_mapping := public.upsert_coa_mapping(
    'coamap:' || p_shop_id::text || ':coa-opening:' || p_id,
    p_shop_id, p_id, v_source_type, v_entry_id,
    concat_ws(' — ', btrim(p_name),
              coalesce(nullif(btrim(coalesce(p_opening_counterparty_name,'')),''),
                       nullif(btrim(coalesce(p_counterparty_name,'')),''))),
    coalesce(p_cash_flow_category,'operating'),
    'Opening balance entered in Chart of Accounts');

  update public.chart_of_accounts
     set "openingDate" = p_opening_date,
         "openingEntryId" = v_entry_id,
         "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id;

  select * into v_entry
    from public.balance_sheet_opening_entries where id = v_entry_id;
  select to_jsonb(c) into v_account
    from public.chart_of_accounts c where c.id = p_id;

  -- Deliberately no finance_transactions / finance_accounts write.
  return jsonb_build_object(
    'status','applied','account',v_account,
    'openingEntry',to_jsonb(v_entry),'mapping',v_mapping->'mapping',
    'financeEffect','none');
end $$;
revoke all on function public.upsert_chart_account_with_opening(
  text,uuid,text,text,text,text,text,text,text,text,text,uuid,text,numeric,text,boolean,integer,text,date,text,text,text)
  from public, anon;
grant execute on function public.upsert_chart_account_with_opening(
  text,uuid,text,text,text,text,text,text,text,text,text,uuid,text,numeric,text,boolean,integer,text,date,text,text,text)
  to authenticated;

-- Keep COA opening display/link in sync when its opening entry is
-- reversed or deleted from the COA ledger (or setup). Audit snapshots
-- and the no-finance-effect rule from Muse SQL 19 are preserved.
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
    "reversedByName"=private.balance_sheet_actor(), "reversedAt"=now(),
    "reverseReason"=nullif(btrim(coalesce(p_reason,'')),''),"updatedAt"=now()
  where id=p_id returning * into v_row;
  update public.chart_of_accounts
     set "openingBalance"=0,"updatedAt"=now()
   where "shopId"=p_shop_id and "openingEntryId"=p_id;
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
  delete from public.coa_mappings
   where "shopId"=p_shop_id and "sourceId"=p_id
     and "sourceType" in ('openingEntry','loan');
  update public.chart_of_accounts
     set "openingBalance"=0,"openingEntryId"=null,"updatedAt"=now()
   where "shopId"=p_shop_id and "openingEntryId"=p_id;
  delete from public.balance_sheet_opening_entries where id=p_id;
  return jsonb_build_object('status','applied','financeEffect','none');
end $$;
revoke all on function public.delete_balance_sheet_opening_entry(text,uuid,text) from public, anon;
grant execute on function public.delete_balance_sheet_opening_entry(text,uuid,text) to authenticated;

commit;
