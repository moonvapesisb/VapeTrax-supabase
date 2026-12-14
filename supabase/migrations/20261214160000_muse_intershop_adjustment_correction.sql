-- Created by Muse (Sheru) — Muse SQL 22: Inter-shop payable adjustment correction
-- Status: Not run yet.
-- Barakahu Hostelcity payable target Rs 123,035: adjustment is only
-- target minus live Hostelcity Payable. Existing imported Rs 3,000
-- adjustment is reversed non-cash when live already equals target.
-- No finance transaction / cash / online / Askari effect. Rerun-safe.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.balance_sheet_opening_entries') is null
     or to_regclass('public.finance_accounts') is null
     or to_regprocedure('private.balance_sheet_admin(uuid)') is null then
    raise exception 'apply Muse SQL 19 first';
  end if;
end $$;

-- Allow signed inter-shop adjustments (live payable can exceed target).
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
    raise exception 'Opening entry id, account code/name and date are required.' using errcode='22023';
  end if;
  if p_amount is null then raise exception 'Opening amount is required.' using errcode='22023'; end if;
  if p_ledger_entries is null or jsonb_typeof(p_ledger_entries) <> 'array' then
    raise exception 'Opening ledger entries must be a JSON array.' using errcode='22023';
  end if;
  if p_account_type not in ('retainedEarnings','partnerCapital','partnerCurrentAccount',
      'interShopPayableAdjustment','interShopReceivableAdjustment') and p_amount < 0 then
    raise exception 'Opening amount cannot be negative for this account type.' using errcode='22023';
  end if;
  if p_partner_id is not null and not exists (
    select 1 from public.balance_sheet_partners where id=p_partner_id and "shopId"=p_shop_id) then
    raise exception 'Partner not found in this shop.' using errcode='22023';
  end if;
  select * into v_old from public.balance_sheet_opening_entries where id=p_id for update;
  if found and v_old."shopId" <> p_shop_id then
    raise exception 'That opening entry id belongs to another shop.' using errcode='42501';
  end if;
  if found then
    insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
    values ('balance_sheet_opening_entries',v_old.id,p_shop_id,to_jsonb(v_old),auth.uid(),
            'before balance sheet opening entry edit');
    update public.balance_sheet_opening_entries set
      "accountCode"=btrim(p_account_code),"accountName"=btrim(p_account_name),
      section=p_section,"accountType"=p_account_type,
      "counterpartyName"=nullif(btrim(coalesce(p_counterparty_name,'')),''),
      "counterpartyShopId"=p_counterparty_shop_id,"partnerId"=p_partner_id,
      amount=p_amount,"openingDate"=p_opening_date,
      note=nullif(btrim(coalesce(p_note,'')),''),
      source=nullif(btrim(coalesce(p_source,'')),''),
      "ledgerEntries"=p_ledger_entries,status='posted',revision=revision+1,
      "actorName"=private.balance_sheet_actor(),
      "reversedBy"=null,"reversedByName"=null,"reversedAt"=null,
      "reverseReason"=null,"updatedAt"=now()
    where id=p_id returning * into v_row;
  else
    insert into public.balance_sheet_opening_entries
      (id,"shopId","accountCode","accountName",section,"accountType",
       "counterpartyName","counterpartyShopId","partnerId",amount,
       "openingDate",note,source,"ledgerEntries",status,revision,"actorName","createdBy")
    values (p_id,p_shop_id,btrim(p_account_code),btrim(p_account_name),p_section,p_account_type,
      nullif(btrim(coalesce(p_counterparty_name,'')),''),p_counterparty_shop_id,p_partner_id,
      p_amount,p_opening_date,nullif(btrim(coalesce(p_note,'')),''),
      nullif(btrim(coalesce(p_source,'')),''),p_ledger_entries,'posted',1,
      private.balance_sheet_actor(),auth.uid()::text)
    returning * into v_row;
  end if;
  return jsonb_build_object('status','applied','entry',to_jsonb(v_row),'financeEffect','none');
end $$;
revoke all on function public.upsert_balance_sheet_opening_entry(
  text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text,jsonb) from public, anon;
grant execute on function public.upsert_balance_sheet_opening_entry(
  text,uuid,text,text,text,text,numeric,date,text,uuid,text,text,text,jsonb) to authenticated;

-- Template import: force inter-shop adjustment to target-live, skip/reverse at zero.
create or replace function public.apply_balance_sheet_template(
  p_shop_id uuid, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_item jsonb; v_partners integer := 0; v_entries integer := 0;
        v_live numeric; v_desired numeric; v_existing public.balance_sheet_opening_entries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Balance Sheet template payload is required.' using errcode='22023';
  end if;
  for v_item in select value from jsonb_array_elements(coalesce(p_payload->'partners','[]'::jsonb)) loop
    perform public.upsert_balance_sheet_partner(
      v_item->>'id',p_shop_id,v_item->>'name',(v_item->>'sharePercent')::numeric,v_item->>'note');
    v_partners := v_partners + 1;
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_payload->'entries','[]'::jsonb)) loop
    if v_item->>'accountType' = 'interShopPayableAdjustment'
       and coalesce(v_item->>'counterpartyName','') ilike '%hostelcity%' then
      select coalesce(abs(balance),0) into v_live
        from public.finance_accounts
       where "ownerShopId"=p_shop_id and "accountClass"='currentLiability'
         and name ilike '%hostelcity payable%' and not "isArchived"
       order by lower(name) limit 1;
      v_live := coalesce(v_live,0);
      v_desired := round(123035 - v_live,2);
      if v_desired = 0 then
        select * into v_existing from public.balance_sheet_opening_entries
         where id=v_item->>'id' and "shopId"=p_shop_id for update;
        if found and v_existing.status='posted' then
          insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
          values ('balance_sheet_opening_entries',v_existing.id,p_shop_id,to_jsonb(v_existing),auth.uid(),
                  'inter-shop adjustment reversed: live Hostelcity Payable already equals target 123035');
          update public.balance_sheet_opening_entries set status='reversed',
            "accountCode"='2020',"reversedBy"=auth.uid()::text,
            "reversedByName"=private.balance_sheet_actor(),"reversedAt"=now(),
            "reverseReason"='Live Hostelcity Payable already equals target Rs 123,035; adjustment would double-count',
            "updatedAt"=now() where id=v_existing.id;
        end if;
        continue;
      end if;
      v_item := jsonb_set(v_item,'{amount}',to_jsonb(v_desired));
      v_item := jsonb_set(v_item,'{accountCode}','"2020"'::jsonb);
      v_item := jsonb_set(v_item,'{note}',to_jsonb(
        'Final Hostelcity pending Rs 123,035 less live Hostelcity Payable Rs '
        || trim(to_char(v_live,'FM999,999,990.00'))
        || '; only difference imported, non-cash, no account effect'));
    end if;
    perform public.upsert_balance_sheet_opening_entry(
      v_item->>'id',p_shop_id,v_item->>'accountCode',v_item->>'accountName',
      v_item->>'section',v_item->>'accountType',(v_item->>'amount')::numeric,
      (v_item->>'openingDate')::date,v_item->>'counterpartyName',
      nullif(v_item->>'counterpartyShopId','')::uuid,nullif(v_item->>'partnerId',''),
      v_item->>'note',v_item->>'source',coalesce(v_item->'ledgerEntries','[]'::jsonb));
    v_entries := v_entries + 1;
  end loop;
  return jsonb_build_object('status','applied','partners',v_partners,'entries',v_entries,'financeEffect','none');
end $$;
revoke all on function public.apply_balance_sheet_template(uuid,jsonb) from public, anon;
grant execute on function public.apply_balance_sheet_template(uuid,jsonb) to authenticated;

-- Correct already-imported adjustment (non-cash, audited, idempotent).
do $$
declare r record; v_live numeric; v_desired numeric;
begin
  for r in
    select * from public.balance_sheet_opening_entries
     where "accountType"='interShopPayableAdjustment' and status='posted'
       and coalesce("counterpartyName",'') ilike '%hostelcity%'
     for update
  loop
    select coalesce(abs(balance),0) into v_live from public.finance_accounts
     where "ownerShopId"=r."shopId" and "accountClass"='currentLiability'
       and name ilike '%hostelcity payable%' and not "isArchived"
     order by lower(name) limit 1;
    v_live := coalesce(v_live,0);
    v_desired := round(123035 - v_live,2);
    if v_desired = 0 or r.amount <> v_desired or r."accountCode" <> '2020' then
      insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
      values ('balance_sheet_opening_entries',r.id,r."shopId",to_jsonb(r),auth.uid(),
              'Muse SQL 22 inter-shop adjustment correction: target 123035 minus live payable');
      if v_desired = 0 then
        update public.balance_sheet_opening_entries set status='reversed',"accountCode"='2020',
          "reversedAt"=now(),"reverseReason"='Live Hostelcity Payable already equals target Rs 123,035; adjustment would double-count',
          "updatedAt"=now() where id=r.id;
      else
        update public.balance_sheet_opening_entries set amount=v_desired,"accountCode"='2020',
          note='Final Hostelcity pending Rs 123,035 less live Hostelcity Payable Rs '
               || trim(to_char(v_live,'FM999,999,990.00'))
               || '; only difference imported, non-cash, no account effect',
          revision=revision+1,"updatedAt"=now() where id=r.id;
      end if;
    end if;
    -- Classify under Inter-shop Payable 2020, never Customer Advances 2010.
    update public.coa_mappings m set "coaId"=c.id,"sourceLabel"='Inter-shop payable adjustment',
      "cashFlowCategory"='financing',"isActive"=true,"updatedAt"=now()
      from public.chart_of_accounts c
     where c."shopId"=r."shopId" and c.code='2020'
       and m."shopId"=r."shopId" and m."sourceType"='openingEntry' and m."sourceId"=r.id;
  end loop;
end $$;

commit;
