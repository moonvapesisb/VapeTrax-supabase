-- Created by Muse (Sheru) — Muse SQL 14: Employee Allowance custom overuse amount
-- Status: NOT RUN YET in Supabase. Run after Muse SQL 12 and before deploying the matching app build.
-- =====================================================================
-- User addition (13 Dec 2026): over-used ml default charge is custom
-- Rs90/ml per employee; admin can change it or choose sale price.
-- Custom over-coil amount is optional: blank means coil sale price.
-- Existing profiles default to custom Rs90/ml. On first run Dec 2026
-- onward recalculates, so Sabtain December 12ml over x Rs90 = Rs1,080.
-- Changing mode/rate (or allowance/coil benefit) recalculates the
-- CURRENT Pakistan month chronologically across linked shops:
-- stored entry chargeRate/benefitCharge/overCharge, payable credit
-- rows + customer balance, and allowance expense. Previous months
-- keep their historical stored breakdown. Benefit coil still charges
-- employee-pays; allowance expense stays non-cash at cost.
-- Additive/rerun-safe. One transaction. Requires Muse SQL 12.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.allowance_recalculate_month(uuid,text,text,text,text,uuid)') is null then
    raise exception 'apply Muse SQL 12 allowance overuse charge first';
  end if;
end $$;

alter table public.employee_allowances
  add column if not exists "overuseChargeMode" text,
  add column if not exists "customOverMlRate" numeric,
  add column if not exists "customOverCoilAmount" numeric;

update public.employee_allowances
   set "overuseChargeMode" = case
         when "overuseChargeMode" in ('sale_price','custom')
           then "overuseChargeMode" else 'custom' end,
       "customOverMlRate" = coalesce("customOverMlRate", 90);

alter table public.employee_allowances
  alter column "overuseChargeMode" set default 'custom',
  alter column "overuseChargeMode" set not null,
  alter column "customOverMlRate" set default 90;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'employee_allowances_overuse_charge_mode_check'
                    and conrelid = 'public.employee_allowances'::regclass) then
    alter table public.employee_allowances
      add constraint employee_allowances_overuse_charge_mode_check
      check ("overuseChargeMode" in ('sale_price','custom'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'employee_allowances_custom_over_rates_check'
                    and conrelid = 'public.employee_allowances'::regclass) then
    alter table public.employee_allowances
      add constraint employee_allowances_custom_over_rates_check
      check (("customOverMlRate" is null or "customOverMlRate" >= 0)
         and ("customOverCoilAmount" is null or "customOverCoilAmount" >= 0)
         and ("overuseChargeMode" <> 'custom'
              or "customOverMlRate" is not null));
  end if;
end $$;

-- Chronological month recalculation across linked shops. Manual/code
-- entries get exact stored breakdowns; legacy credit receipts consume
-- allowance in date order and their sale-price charge is included in
-- the returned month total (their credit already exists on the sale).
create or replace function private.allowance_recalculate_month(
  p_shop_id uuid, p_employee_key text, p_month text,
  p_actor_name text default 'System', p_actor_role text default 'admin',
  p_uid uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_profile public.employee_allowances%rowtype;
  v_ml_allowance numeric := 0;
  v_coil_limit numeric := 0;
  v_ml_sofar numeric := 0;
  v_coils_sofar numeric := 0;
  v_total_charge numeric := 0;
  v_ml_over_charge numeric := 0;
  v_coil_benefit_charge numeric := 0;
  v_coil_over_charge numeric := 0;
  v_event record;
  v_within numeric;
  v_over numeric;
  v_rate numeric;
  v_benefit numeric;
  v_over_charge numeric;
  v_amount numeric;
  v_expense numeric;
  v_cost_missing boolean;
  v_credit_existed boolean;
  v_expense_id text;
begin
  select * into v_profile
    from public.employee_allowances a
   where a."employeeKey" = lower(btrim(coalesce(p_employee_key, '')))
     and a."employeeKey" <> ''
     and (a."shopId" = p_shop_id
          or exists (select 1 from public.shop_links l
                      where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                         or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
   order by (a."shopId" = p_shop_id) desc, a."createdAt"
   limit 1;
  if not found then
    return jsonb_build_object('status', 'not_found', 'month', p_month);
  end if;
  v_ml_allowance := coalesce(v_profile."monthlyMlAllowance", 0);
  v_coil_limit := case when v_profile."coilBenefitType" = 'none'
                       then 0 else coalesce(v_profile."coilMonthlyLimit", 0) end;

  for v_event in
    with shops as (
      select a.id as allowance_id, a."shopId" as shop_id,
             a."customerId" as customer_id, a."coilPrice" as coil_price,
             a."overuseChargeMode" as overuse_charge_mode,
             a."customOverMlRate" as custom_over_ml_rate,
             a."customOverCoilAmount" as custom_over_coil_amount
        from public.employee_allowances a
       where a."employeeKey" = lower(btrim(p_employee_key))
         and (a."shopId" = p_shop_id
              or exists (select 1 from public.shop_links l
                          where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                             or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
    ),
    events as (
      select 'manual'::text as source, u.id as event_id,
             u."shopId" as shop_id, u."customerId" as customer_id,
             u."allowanceId" as allowance_id, sh.coil_price,
             sh.overuse_charge_mode, sh.custom_over_ml_rate,
             sh.custom_over_coil_amount,
             u."usageDate" as usage_date,
             ((u."usageDate"::timestamp + interval '12 hours')
               at time zone 'Asia/Karachi') as event_at,
             u."createdAt" as sort_at, u."kind" as kind,
             u."quantity" as quantity,
             case when u."kind" = 'ml' then u."quantity" else 0 end as ml,
             case when u."kind" = 'coil' then u."quantity" else 0 end as coils,
             0::numeric as ml_value, 0::numeric as coil_value,
             u."productName" as product_name,
             pr."pricePerMl" as price_per_ml,
             pr."sellingPrice" as selling_price,
             pr."unitCostPerMl" as unit_cost_per_ml,
             pr."costPrice" as cost_price,
             u."amountPayable" as old_amount, u."expenseId" as old_expense_id,
             a."employeeName" as employee_name
        from public.allowance_usage u
        join shops sh on sh.allowance_id = u."allowanceId"
        join public.employee_allowances a on a.id = u."allowanceId"
        left join public.products pr on pr.id = u."productId"
       where to_char(u."usageDate", 'YYYY-MM') = p_month
      union all
      select 'receipt', s.id, s."shopId", s."customerId", sh.allowance_id,
             sh.coil_price, sh.overuse_charge_mode,
             sh.custom_over_ml_rate, sh.custom_over_coil_amount,
             (s."saleDate" at time zone 'Asia/Karachi')::date,
             s."saleDate", s."saleDate", 'receipt', 0,
             coalesce(sum(case
               when item->>'saleType' = 'refill'
                 then coalesce((item->>'refillAmount')::numeric, 0)
                      * coalesce((item->>'quantity')::numeric, 1)
               when item->>'saleType' = 'full_bottle'
                 then coalesce((item->>'bottleSize')::numeric, 0)
                      * coalesce((item->>'quantity')::numeric, 1)
               else 0 end), 0),
             coalesce(sum(case
               when lower(coalesce(item->>'category', '')) in ('coil','coils')
                 or (coalesce(item->>'category', '') = ''
                     and (item->>'productName') ~* '\m(coil|pod|cart)\M')
                 then coalesce((item->>'quantity')::numeric, 1)
               else 0 end), 0),
             coalesce(sum(case
               when item->>'saleType' in ('refill','full_bottle')
                 then coalesce((item->>'totalPrice')::numeric, 0)
               else 0 end), 0),
             coalesce(sum(case
               when lower(coalesce(item->>'category', '')) in ('coil','coils')
                 or (coalesce(item->>'category', '') = ''
                     and (item->>'productName') ~* '\m(coil|pod|cart)\M')
                 then coalesce((item->>'totalPrice')::numeric, 0)
               else 0 end), 0),
             null, null, null, null, null, 0, null, null
        from public.sales s
        join shops sh on sh.shop_id = s."shopId" and sh.customer_id = s."customerId"
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(s."items") = 'array' then s."items" else '[]'::jsonb end) item
       where s."paymentMethod" in ('credit','split')
         and to_char((s."saleDate" at time zone 'Asia/Karachi'), 'YYYY-MM') = p_month
         and (s."paymentMethod" = 'credit'
              or coalesce((s."splitAmounts"->>'credit')::numeric, 0) > 0)
       group by s.id, s."shopId", s."customerId", sh.allowance_id,
                sh.coil_price, sh.overuse_charge_mode,
                sh.custom_over_ml_rate, sh.custom_over_coil_amount,
                s."saleDate"
    )
    select * from events
     where ml > 0 or coils > 0
     order by event_at, sort_at, source, event_id
  loop
    if v_event.source = 'receipt' then
      v_within := greatest(0, least(v_event.ml, v_ml_allowance - v_ml_sofar));
      v_over := greatest(0, v_event.ml - v_within);
      v_rate := case
        when v_event.overuse_charge_mode = 'custom'
          then coalesce(v_event.custom_over_ml_rate, 0)
        when v_event.ml > 0 then v_event.ml_value / v_event.ml else 0 end;
      v_over_charge := round(v_over * v_rate, 2);
      v_ml_over_charge := round(v_ml_over_charge + v_over_charge, 2);
      v_total_charge := round(v_total_charge + v_over_charge, 2);
      v_within := greatest(0, least(v_event.coils, v_coil_limit - v_coils_sofar));
      v_over := greatest(0, v_event.coils - v_within);
      v_benefit := round(v_within * coalesce(v_event.coil_price, 0), 2);
      v_rate := case
        when v_event.overuse_charge_mode = 'custom'
             and v_event.custom_over_coil_amount is not null
          then v_event.custom_over_coil_amount
        when v_event.coils > 0 then v_event.coil_value / v_event.coils else 0 end;
      v_over_charge := round(v_over * v_rate, 2);
      v_coil_benefit_charge := round(v_coil_benefit_charge + v_benefit, 2);
      v_coil_over_charge := round(v_coil_over_charge + v_over_charge, 2);
      v_total_charge := round(v_total_charge + v_benefit + v_over_charge, 2);
      v_ml_sofar := round(v_ml_sofar + v_event.ml, 2);
      v_coils_sofar := v_coils_sofar + v_event.coils;
      continue;
    end if;

    if v_event.kind = 'ml' then
      v_within := round(greatest(0, least(v_event.quantity, v_ml_allowance - v_ml_sofar)), 2);
      v_over := round(v_event.quantity - v_within, 2);
      v_rate := case when v_event.overuse_charge_mode = 'custom'
        then coalesce(v_event.custom_over_ml_rate, 0)
        else coalesce(nullif(v_event.price_per_ml, 0), 100) end;
      v_benefit := 0;
      v_over_charge := round(v_over * v_rate, 2);
      v_ml_over_charge := round(v_ml_over_charge + v_over_charge, 2);
      v_ml_sofar := round(v_ml_sofar + v_event.quantity, 2);
    else
      v_within := greatest(0, least(v_event.quantity, v_coil_limit - v_coils_sofar));
      v_over := greatest(0, v_event.quantity - v_within);
      v_rate := case when v_event.overuse_charge_mode = 'custom'
                          and v_event.custom_over_coil_amount is not null
        then v_event.custom_over_coil_amount
        else coalesce(v_event.selling_price, 0) end;
      v_benefit := round(v_within * coalesce(v_event.coil_price, 0), 2);
      v_over_charge := round(v_over * v_rate, 2);
      v_coil_benefit_charge := round(v_coil_benefit_charge + v_benefit, 2);
      v_coil_over_charge := round(v_coil_over_charge + v_over_charge, 2);
      v_coils_sofar := v_coils_sofar + v_event.quantity;
    end if;
    v_amount := round(v_benefit + v_over_charge, 2);
    v_total_charge := round(v_total_charge + v_amount, 2);

    -- Allowance expense at cost, within portion only.
    v_expense := 0; v_cost_missing := false;
    if v_within > 0 then
      if v_event.kind = 'ml' then
        if coalesce(v_event.unit_cost_per_ml, 0) <= 0 then v_cost_missing := true;
        else v_expense := round(v_within * v_event.unit_cost_per_ml, 2); end if;
      else
        if coalesce(v_event.cost_price, 0) <= 0 then v_cost_missing := true;
        else v_expense := round(v_within
          * greatest(v_event.cost_price - coalesce(v_event.coil_price, 0), 0), 2);
        end if;
      end if;
    end if;
    v_expense_id := case when v_expense > 0 or v_cost_missing
                         then 'allowance-exp:' || v_event.event_id end;

    update public.allowance_usage set
      "amountPayable" = v_amount,
      "withinQuantity" = v_within, "overQuantity" = v_over,
      "chargeRate" = v_rate, "benefitCharge" = v_benefit,
      "overCharge" = v_over_charge,
      "allowanceExpenseAmount" = v_expense, "costMissing" = v_cost_missing,
      "expenseId" = v_expense_id, "updatedAt" = now()
     where id = v_event.event_id;

    -- Payable credit row + customer balance, delta-exact.
    select exists (select 1 from public.credits
                    where id = 'allowance:' || v_event.event_id)
      into v_credit_existed;
    if v_amount > 0 then
      insert into public.credits (
        id, "shopId", "customerId", "transactionType", amount, description,
        "actorName", "actorRole", "createdBy", "createdAt", "createdAtClient")
      values (
        'allowance:' || v_event.event_id, v_event.shop_id, v_event.customer_id,
        'given', v_amount,
        'Employee allowance charge — ' || coalesce(v_event.employee_name, 'Employee')
          || ' ' || v_event.quantity
          || case when v_event.kind = 'ml' then 'ml' else ' coil' end
          || ' (within ' || v_within || ', over ' || v_over
          || case when v_event.kind = 'ml'
                  then 'ml x Rs ' || v_rate
                    || case when v_event.overuse_charge_mode = 'custom'
                            then '/ml custom rate' else '/ml sale price' end
                  else ' coil x Rs ' || v_rate
                    || case when v_event.overuse_charge_mode = 'custom'
                            then ' custom amount' else ' selling price' end end
          || ', not a sale)',
        p_actor_name, p_actor_role, p_uid::text, now(), now())
      on conflict (id) do update set
        amount = excluded.amount, description = excluded.description;
      update public.customers set
        "creditBalance" = round((coalesce("creditBalance", 0)
          + case when v_credit_existed then v_amount - coalesce(v_event.old_amount, 0)
                 else v_amount end) * 100) / 100,
        "updatedAt" = now()
       where id = v_event.customer_id and "shopId" = v_event.shop_id;
    elsif v_credit_existed then
      delete from public.credits where id = 'allowance:' || v_event.event_id;
      update public.customers set
        "creditBalance" = round((coalesce("creditBalance", 0)
          - coalesce(v_event.old_amount, 0)) * 100) / 100,
        "updatedAt" = now()
       where id = v_event.customer_id and "shopId" = v_event.shop_id;
    end if;

    -- Non-cash allowance expense row.
    perform set_config('app.allowance_reversal', '1', true);
    if v_expense > 0 or v_cost_missing then
      insert into public.expenses (
        id, "shopId", category, description, amount, "expenseDate",
        "paidFromAccountId", "vendorId", "allowanceUsageId",
        "createdAtClient", "createdAt", "updatedAt",
        "actorName", "actorRole", "createdBy")
      values (
        v_expense_id, v_event.shop_id, 'Employee Allowance',
        'Employee allowance — ' || coalesce(v_event.employee_name, 'Employee')
          || ' ' || v_event.quantity
          || case when v_event.kind = 'ml' then 'ml ' else ' coil ' end
          || coalesce(v_event.product_name, '')
          || ' (within ' || v_within || ', non-cash, at cost)'
          || case when v_cost_missing
               then ' — COST MISSING: fix product cost, expense Rs 0' else '' end,
        v_expense,
        (v_event.usage_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi',
        null, null, v_event.event_id,
        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        now(), now(), coalesce(p_actor_name, 'System'),
        coalesce(p_actor_role, 'admin'), p_uid::text)
      on conflict (id) do update set
        amount = excluded.amount, description = excluded.description,
        "expenseDate" = excluded."expenseDate", "updatedAt" = now();
    else
      delete from public.expenses
       where "allowanceUsageId" = v_event.event_id
          or id = 'allowance-exp:' || v_event.event_id;
    end if;
    perform set_config('app.allowance_reversal', '', true);
  end loop;

  return jsonb_build_object(
    'status', 'applied', 'month', p_month,
    'mlAllowance', v_ml_allowance, 'mlUsed', v_ml_sofar,
    'mlRemaining', greatest(0, v_ml_allowance - v_ml_sofar),
    'mlOver', greatest(0, v_ml_sofar - v_ml_allowance),
    'mlOverCharge', v_ml_over_charge,
    'coilLimit', v_coil_limit, 'coilsUsed', v_coils_sofar,
    'coilsRemaining', greatest(0, v_coil_limit - v_coils_sofar),
    'coilsOver', greatest(0, v_coils_sofar - v_coil_limit),
    'coilBenefitCharge', v_coil_benefit_charge,
    'coilOverCharge', v_coil_over_charge,
    'overuseChargeMode', v_profile."overuseChargeMode",
    'customOverMlRate', v_profile."customOverMlRate",
    'customOverCoilAmount', v_profile."customOverCoilAmount",
    'totalCharge', v_total_charge);
end $$;
revoke all on function private.allowance_recalculate_month(uuid, text, text, text, text, uuid)
  from public, anon, authenticated;

create or replace function public.verify_employee_code(
  p_shop_id uuid,
  p_code text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.employee_allowances%rowtype;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  select * into v_row from public.employee_allowances
   where "shopId" = p_shop_id and "isActive"
     and "employeeCodeHash" = encode(sha256(convert_to(p_shop_id::text || ':' || btrim(coalesce(p_code, '')), 'UTF8')), 'hex');
  if not found then
    return jsonb_build_object('status', 'invalid_code');
  end if;
  return jsonb_build_object(
    'status', 'ok', 'allowanceId', v_row.id, 'customerId', v_row."customerId",
    'employeeName', v_row."employeeName", 'employeeKey', v_row."employeeKey",
    'monthlyMlAllowance', v_row."monthlyMlAllowance",
    'coilBenefitType', v_row."coilBenefitType",
    'coilMonthlyLimit', v_row."coilMonthlyLimit", 'coilPrice', v_row."coilPrice",
    'overuseMode', v_row."overuseMode",
    'overuseChargeMode', v_row."overuseChargeMode",
    'customOverMlRate', v_row."customOverMlRate",
    'customOverCoilAmount', v_row."customOverCoilAmount");
end $$;

revoke all on function public.verify_employee_code(uuid, text) from public, anon;
grant execute on function public.verify_employee_code(uuid, text) to authenticated;
create or replace function public.get_employee_allowance_combined(
  p_shop_id uuid,
  p_employee_key text,
  p_month text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_shops jsonb;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_employee_key), '') = '' then
    raise exception 'Employee key is required for combined allowance.' using errcode = '22023';
  end if;
  if coalesce(p_month, '') !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be yyyy-MM.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(shop_data order by shop_data->>'isThisShop' desc), '[]'::jsonb)
    into v_shops
  from (
    select jsonb_build_object(
      'shopId', a."shopId",
      'shopName', private.transfer_shop_name(a."shopId"),
      'creditBalance', (select c."creditBalance" from public.customers c
                         where c.id = a."customerId" and c."shopId" = a."shopId"),
      'isThisShop', a."shopId" = p_shop_id,
      'profile', jsonb_build_object(
        'id', a.id, 'customerId', a."customerId",
        'employeeName', a."employeeName", 'employeeKey', a."employeeKey",
        'monthlyMlAllowance', a."monthlyMlAllowance",
        'coilBenefitType', a."coilBenefitType",
        'coilMonthlyLimit', a."coilMonthlyLimit", 'coilPrice', a."coilPrice",
        'isActive', a."isActive", 'overuseMode', a."overuseMode",
        'overuseChargeMode', a."overuseChargeMode",
        'customOverMlRate', a."customOverMlRate",
        'customOverCoilAmount', a."customOverCoilAmount",
        'codeSet', a."employeeCodeHash" is not null),
      'manualUsage', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', u.id, 'allowanceId', u."allowanceId", 'customerId', u."customerId",
          'usageDate', u."usageDate", 'kind', u."kind", 'quantity', u."quantity",
          'productId', u."productId", 'productName', u."productName", 'stockDeducted', u."stockDeducted", 'amountPayable', u."amountPayable", 'allowanceExpenseAmount', u."allowanceExpenseAmount", 'costMissing', u."costMissing", 'expenseId', u."expenseId",
          'withinQuantity', u."withinQuantity", 'overQuantity', u."overQuantity", 'chargeRate', u."chargeRate", 'benefitCharge', u."benefitCharge", 'overCharge', u."overCharge", 'note', u."note") order by u."usageDate", u."createdAt")
        from public.allowance_usage u
        where u."allowanceId" = a.id
          and to_char(u."usageDate", 'YYYY-MM') = p_month), '[]'::jsonb),
      'sales', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id, 'customerId', s."customerId",
          'paymentMethod', s."paymentMethod", 'totalAmount', s."totalAmount",
          'splitAmounts', s."splitAmounts", 'items', s."items",
          'saleDate', s."saleDate", 'saleDateClient', s."saleDateClient")
          order by s."saleDate")
        from public.sales s
        where s."shopId" = a."shopId" and s."customerId" = a."customerId"
          and s."paymentMethod" in ('credit','split')
          and to_char((s."saleDate" at time zone 'Asia/Karachi'), 'YYYY-MM') = p_month),
        '[]'::jsonb)
    ) as shop_data
    from public.employee_allowances a
    where a."employeeKey" = lower(btrim(p_employee_key))
      and (a."shopId" = p_shop_id
           or exists (select 1 from public.shop_links l
                       where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                          or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
  ) shops;
  return jsonb_build_object('employeeKey', lower(btrim(p_employee_key)),
                            'month', p_month, 'shops', v_shops);
end $$;

revoke all on function public.get_employee_allowance_combined(uuid, text, text) from public, anon;
grant execute on function public.get_employee_allowance_combined(uuid, text, text) to authenticated;
create or replace function private.allowance_record_usage(
  p_shop_id uuid,
  p_profile public.employee_allowances,
  p_kind text, p_quantity numeric, p_product_id text,
  p_note text, p_usage_date date,
  p_actor_name text, p_actor_role text, p_uid uuid,
  p_existing_usage_id text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_month text := to_char(p_usage_date, 'YYYY-MM');
  v_used record;
  v_ml_over numeric := 0;
  v_coils_over numeric := 0;
  v_amount numeric := 0;
  v_product public.products%rowtype;
  v_changes jsonb := '[]'::jsonb;
  v_id text := coalesce(p_existing_usage_id, gen_random_uuid()::text);
  v_price_per_ml numeric;
  v_over_portion numeric := 0;
  v_within numeric := 0;
  v_used_before numeric := 0;
  v_allowance numeric := 0;
  v_rate numeric := 0;
  v_benefit_charge numeric := 0;
  v_over_charge numeric := 0;
  v_recalc jsonb;
  v_saved public.allowance_usage%rowtype;
  v_expense numeric := 0;
  v_cost_missing boolean := false;
  v_expense_id text := null;
begin
  if p_product_id is null or btrim(p_product_id) = '' then
    raise exception 'Select the flavour/coil product so stock can be deducted.' using errcode = '22023';
  end if;
  select * into v_product from public.products
   where id = p_product_id and "shopId" = p_shop_id;
  if not found then
    raise exception 'Product not found in this shop.' using errcode = '22023';
  end if;

  select * into v_used from private.allowance_month_usage(
    p_shop_id, p_profile."employeeKey", v_month);
  v_allowance := case when p_kind = 'ml' then p_profile."monthlyMlAllowance"
    else case when p_profile."coilBenefitType" = 'none' then 0
              else p_profile."coilMonthlyLimit" end end;
  v_used_before := case when p_kind = 'ml'
    then coalesce(v_used.ml_used, 0) else coalesce(v_used.coils_used, 0) end;
  -- Incremental over portion of THIS entry only. Charging the whole
  -- month overage again on every later entry was the old bug.
  v_within := round(greatest(0, least(p_quantity, v_allowance - v_used_before)), 2);
  v_over_portion := round(p_quantity - v_within, 2);
  if p_kind = 'ml' then
    v_ml_over := greatest(0, v_used_before + p_quantity - v_allowance);
  else
    v_coils_over := greatest(0, v_used_before + p_quantity - v_allowance);
  end if;
  if v_over_portion > 0 and p_profile."overuseMode" = 'block' then
    raise exception 'Allowance finished for % this month. Admin can change overuse mode or record manually.',
      p_profile."employeeName" using errcode = '22023';
  end if;

  -- Employee overuse charge: SALE price by default (over ml x selected
  -- flavour refill sale price/ml; over coil x selling price), or the
  -- admin-customized Rs/ml / Rs/coil in custom mode. Benefit coil
  -- charges employee-pays (Talha 500, Sabtain free 0).
  if p_kind = 'coil' then
    v_rate := case when p_profile."overuseChargeMode" = 'custom'
                        and p_profile."customOverCoilAmount" is not null
      then p_profile."customOverCoilAmount"
      else coalesce(v_product."sellingPrice", 0) end;
    v_benefit_charge := round(v_within * p_profile."coilPrice", 2);
  else
    v_price_per_ml := coalesce(nullif(v_product."pricePerMl", 0), 100);
    v_rate := case when p_profile."overuseChargeMode" = 'custom'
      then coalesce(p_profile."customOverMlRate", 0)
      else v_price_per_ml end;
    v_benefit_charge := 0;
  end if;
  v_over_charge := round(v_over_portion * v_rate, 2);
  v_amount := round(v_benefit_charge + v_over_charge, 2);

  -- Employee Allowance expense at COST only (user 12 Dec 2026):
  -- within-allowance portion only; over portion is payable, not
  -- expense. No selling-price fallback: cost missing => Rs 0 + flag.
  if v_within > 0 then
    if p_kind = 'ml' then
      if coalesce(v_product."unitCostPerMl", 0) <= 0 then
        v_cost_missing := true;
      else
        v_expense := round(v_within * v_product."unitCostPerMl", 2);
      end if;
    else
      if coalesce(v_product."costPrice", 0) <= 0 then
        v_cost_missing := true;
      else
        -- Sabtain free coil: full cost. Talha: cost - 500 (150 at 650).
        v_expense := round(v_within
          * greatest(v_product."costPrice" - p_profile."coilPrice", 0), 2);
      end if;
    end if;
  end if;

  v_changes := private.allowance_deduct_stock(
    p_shop_id, p_product_id, p_kind, p_quantity,
    p_profile."employeeName", p_actor_name, p_actor_role, p_uid);

  insert into public.allowance_usage (
    id, "shopId", "allowanceId", "customerId", "usageDate", "kind",
    "quantity", "productId", "productName", "stockDeducted", "bottleChanges",
    "amountPayable", "withinQuantity", "overQuantity", "chargeRate",
    "benefitCharge", "overCharge",
    "expenseId", "allowanceExpenseAmount", "costMissing",
    "note", "actorName", "actorRole", "createdBy"
  ) values (
    v_id, p_shop_id, p_profile.id, p_profile."customerId", p_usage_date,
    p_kind, p_quantity, p_product_id, v_product.name, true, v_changes,
    v_amount, v_within, v_over_portion, v_rate, v_benefit_charge, v_over_charge,
    case when v_expense > 0 or v_cost_missing then 'allowance-exp:' || v_id end,
    v_expense, v_cost_missing,
    coalesce(nullif(btrim(coalesce(p_note, '')), ''),
             'Employee allowance (no sale)'),
    p_actor_name, p_actor_role, p_uid::text
  );
  -- Non-cash Employee Allowance expense: paidFromAccountId NULL and
  -- no finance_transactions row, so cash/bank balances never move.
  if v_expense > 0 or v_cost_missing then
    v_expense_id := 'allowance-exp:' || v_id;
    insert into public.expenses (
      id, "shopId", category, description, amount, "expenseDate",
      "paidFromAccountId", "vendorId", "allowanceUsageId",
      "createdAtClient", "createdAt", "updatedAt",
      "actorName", "actorRole", "createdBy")
    values (
      v_expense_id, p_shop_id, 'Employee Allowance',
      'Employee allowance — ' || p_profile."employeeName" || ' '
        || p_quantity || case when p_kind = 'ml' then 'ml ' else ' coil ' end
        || v_product.name || ' (non-cash, at cost)'
        || case when v_cost_missing
             then ' — COST MISSING: fix product cost, expense Rs 0' else '' end,
      v_expense,
      (p_usage_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi',
      null, null, v_id,
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), now(), coalesce(p_actor_name, 'System'),
      coalesce(p_actor_role, 'admin'), p_uid::text)
    on conflict (id) do nothing;
  end if;
  perform private.allowance_record_payable(
    v_id, p_shop_id, p_profile."customerId", v_amount,
    'Employee allowance payable — ' || p_profile."employeeName" || ' '
      || p_quantity || case when p_kind = 'ml' then 'ml' else ' coil' end
      || ' (within ' || v_within || ', over ' || v_over_portion
      || case when p_kind = 'ml'
              then 'ml x Rs ' || v_rate
                || case when p_profile."overuseChargeMode" = 'custom'
                        then '/ml custom rate' else '/ml sale price' end
              else ' coil x Rs ' || v_rate
                || case when p_profile."overuseChargeMode" = 'custom'
                        then ' custom amount' else ' selling price' end end
      || ', not a sale)',
    p_actor_name, p_actor_role, p_uid);

  -- Chronological recalculation: a backdated entry shifts the
  -- within/over split of later entries; stored breakdowns, payable
  -- credits and expenses for the whole month are corrected here.
  v_recalc := private.allowance_recalculate_month(
    p_shop_id, p_profile."employeeKey", v_month,
    p_actor_name, p_actor_role, p_uid);
  select * into v_saved from public.allowance_usage where id = v_id;
  return jsonb_build_object(
    'status', 'applied', 'usageId', v_id, 'allowanceId', p_profile.id,
    'employeeName', p_profile."employeeName", 'employeeKey', p_profile."employeeKey",
    'kind', p_kind, 'quantity', p_quantity, 'productName', v_product.name,
    'allowance', v_allowance, 'usedBefore', v_used_before,
    'remainingBefore', greatest(0, v_allowance - v_used_before),
    'withinQuantity', coalesce(v_saved."withinQuantity", v_within),
    'overQuantity', coalesce(v_saved."overQuantity", v_over_portion),
    'chargeRate', coalesce(v_saved."chargeRate", v_rate),
    'benefitCharge', coalesce(v_saved."benefitCharge", v_benefit_charge),
    'overCharge', coalesce(v_saved."overCharge", v_over_charge),
    'amountPayable', coalesce(v_saved."amountPayable", v_amount),
    'overuseChargeMode', p_profile."overuseChargeMode",
    'customOverMlRate', p_profile."customOverMlRate",
    'customOverCoilAmount', p_profile."customOverCoilAmount",
    'monthCharge', v_recalc->'totalCharge',
    'mlOver', v_ml_over, 'coilsOver', v_coils_over,
    'allowanceExpenseAmount', coalesce(v_saved."allowanceExpenseAmount", v_expense),
    'costMissing', coalesce(v_saved."costMissing", v_cost_missing),
    'expenseId', v_saved."expenseId", 'stockDeducted', true,
    'month', v_recalc);
end $$;
revoke all on function private.allowance_record_usage(uuid, public.employee_allowances, text, numeric, text, text, date, text, text, uuid, text) from public, anon, authenticated;
revoke all on function private.allowance_record_usage(uuid, public.employee_allowances, text, numeric, text, text, date, text, text, uuid, text) from public, anon, authenticated;

-- Replace the 12-argument profile RPC with optional charge-mode
-- arguments. Old clients sending only the original named arguments
-- still match this function and preserve existing mode/rates.
drop function if exists public.upsert_employee_allowance(
  text, uuid, text, text, numeric, text, integer, numeric, boolean, text, text, text);
create or replace function public.upsert_employee_allowance(
  p_id text,
  p_shop_id uuid,
  p_customer_id text,
  p_employee_name text,
  p_monthly_ml_allowance numeric default 20,
  p_coil_benefit_type text default 'none',
  p_coil_monthly_limit integer default 1,
  p_coil_price numeric default 0,
  p_is_active boolean default true,
  p_notes text default null,
  p_employee_key text default null,
  p_overuse_mode text default 'warn_record',
  p_overuse_charge_mode text default null,
  p_custom_over_ml_rate numeric default null,
  p_custom_over_coil_amount numeric default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_existing public.employee_allowances%rowtype;
  v_actor_name text; v_actor_role text;
  v_charge_mode text;
  v_custom_ml_rate numeric;
  v_custom_coil_amount numeric;
  v_new_key text;
  v_charge_changed boolean := false;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can set employee allowances.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_customer_id), '') = '' or coalesce(btrim(p_employee_name), '') = '' then
    raise exception 'Customer and employee name are required.' using errcode = '22023';
  end if;
  if coalesce(p_coil_benefit_type, 'none') not in ('free','discounted','none') then
    raise exception 'Coil benefit must be free, discounted or none.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.customers
                  where id = p_customer_id and "shopId" = p_shop_id) then
    raise exception 'Customer not found in this shop. Create the customer first.' using errcode = '22023';
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  select * into v_existing from public.employee_allowances
   where "shopId" = p_shop_id and "customerId" = p_customer_id for update;
  if found then
    v_charge_mode := case
      when p_overuse_charge_mode in ('sale_price','custom') then p_overuse_charge_mode
      else coalesce(v_existing."overuseChargeMode", 'custom') end;
    v_custom_ml_rate := coalesce(p_custom_over_ml_rate, v_existing."customOverMlRate", 90);
    v_custom_coil_amount := case
      when p_custom_over_coil_amount is not null then p_custom_over_coil_amount
      when p_overuse_charge_mode is not null then null
      else v_existing."customOverCoilAmount" end;
    if v_charge_mode = 'custom'
       and (v_custom_ml_rate is null or v_custom_ml_rate < 0
            or (v_custom_coil_amount is not null and v_custom_coil_amount < 0)) then
      raise exception 'Custom overuse needs custom over-ml rate Rs 0 or more; custom coil amount is optional.'
        using errcode = '22023';
    end if;
    v_new_key := lower(btrim(coalesce(
      nullif(btrim(coalesce(p_employee_key, '')), ''), v_existing."employeeKey", '')));
    v_charge_changed :=
      v_existing."monthlyMlAllowance" is distinct from greatest(coalesce(p_monthly_ml_allowance, 20), 0)
      or v_existing."coilBenefitType" is distinct from coalesce(p_coil_benefit_type, 'none')
      or v_existing."coilMonthlyLimit" is distinct from greatest(coalesce(p_coil_monthly_limit, 1), 0)
      or v_existing."coilPrice" is distinct from greatest(coalesce(p_coil_price, 0), 0)
      or v_existing."employeeKey" is distinct from v_new_key
      or coalesce(v_existing."overuseChargeMode", 'custom') is distinct from v_charge_mode
      or v_existing."customOverMlRate" is distinct from v_custom_ml_rate
      or v_existing."customOverCoilAmount" is distinct from v_custom_coil_amount;
    -- Edit: keep the original row id whatever the client sent.
    update public.employee_allowances set
      "employeeName" = btrim(p_employee_name),
      "employeeKey" = v_new_key,
      "monthlyMlAllowance" = greatest(coalesce(p_monthly_ml_allowance, 20), 0),
      "coilBenefitType" = coalesce(p_coil_benefit_type, 'none'),
      "coilMonthlyLimit" = greatest(coalesce(p_coil_monthly_limit, 1), 0),
      "coilPrice" = greatest(coalesce(p_coil_price, 0), 0),
      "isActive" = coalesce(p_is_active, true),
      "overuseMode" = case when p_overuse_mode in ('warn_record','block') then p_overuse_mode else "overuseMode" end,
      "overuseChargeMode" = v_charge_mode,
      "customOverMlRate" = v_custom_ml_rate,
      "customOverCoilAmount" = v_custom_coil_amount,
      "notes" = nullif(btrim(coalesce(p_notes, '')), ''),
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = v_existing.id;
    if v_charge_changed then
      -- Current Pakistan month only: mode/rate (or allowance) change
      -- chronologically recalculates stored entry rates, payable
      -- credits/customer balance and allowance expense. Previous
      -- months keep their historical stored breakdown.
      if coalesce(v_existing."employeeKey", '') <> '' then
        perform private.allowance_recalculate_month(
          p_shop_id, v_existing."employeeKey",
          to_char((now() at time zone 'Asia/Karachi'), 'YYYY-MM'),
          v_actor_name, v_actor_role, v_uid);
      end if;
      if v_new_key <> '' and v_new_key is distinct from v_existing."employeeKey" then
        perform private.allowance_recalculate_month(
          p_shop_id, v_new_key,
          to_char((now() at time zone 'Asia/Karachi'), 'YYYY-MM'),
          v_actor_name, v_actor_role, v_uid);
      end if;
    end if;
    return jsonb_build_object(
      'status', 'applied', 'allowanceId', v_existing.id, 'created', false,
      'overuseChargeMode', v_charge_mode,
      'customOverMlRate', v_custom_ml_rate,
      'customOverCoilAmount', v_custom_coil_amount,
      'currentMonthRecalculated', v_charge_changed);
  end if;

  v_charge_mode := case
    when p_overuse_charge_mode in ('sale_price','custom') then p_overuse_charge_mode
    else 'custom' end;
  v_custom_ml_rate := coalesce(p_custom_over_ml_rate, 90);
  v_custom_coil_amount := p_custom_over_coil_amount;
  if v_charge_mode = 'custom'
     and (v_custom_ml_rate is null or v_custom_ml_rate < 0
          or (v_custom_coil_amount is not null and v_custom_coil_amount < 0)) then
    raise exception 'Custom overuse needs custom over-ml rate Rs 0 or more; custom coil amount is optional.'
      using errcode = '22023';
  end if;
  v_id := coalesce(v_id, gen_random_uuid()::text);
  insert into public.employee_allowances (
    id, "shopId", "customerId", "employeeName", "employeeKey", "monthlyMlAllowance",
    "coilBenefitType", "coilMonthlyLimit", "coilPrice", "isActive", "overuseMode",
    "overuseChargeMode", "customOverMlRate", "customOverCoilAmount", "notes",
    "actorName", "actorRole", "createdBy"
  ) values (
    v_id, p_shop_id, p_customer_id, btrim(p_employee_name),
    lower(btrim(coalesce(p_employee_key, ''))),
    greatest(coalesce(p_monthly_ml_allowance, 20), 0),
    coalesce(p_coil_benefit_type, 'none'),
    greatest(coalesce(p_coil_monthly_limit, 1), 0),
    greatest(coalesce(p_coil_price, 0), 0),
    coalesce(p_is_active, true),
    case when p_overuse_mode in ('warn_record','block') then p_overuse_mode else 'warn_record' end,
    v_charge_mode, v_custom_ml_rate, v_custom_coil_amount,
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_actor_name, v_actor_role, v_uid::text
  ) on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'allowanceId', v_id);
  end if;
  return jsonb_build_object(
    'status', 'applied', 'allowanceId', v_id, 'created', true,
    'overuseChargeMode', v_charge_mode,
    'customOverMlRate', v_custom_ml_rate,
    'customOverCoilAmount', v_custom_coil_amount,
    'currentMonthRecalculated', false);
end $$;

create or replace function public.delete_employee_allowance(
  p_allowance_id text,
  p_shop_id uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row public.employee_allowances%rowtype;
  v_usage public.allowance_usage%rowtype;
  v_actor_name text; v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete employee allowances.' using errcode = '42501';
  end if;
  select * into v_row from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'allowanceId', p_allowance_id);
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  -- Reverse every usage entry first (stock + allowance expense +
  -- payable) so deleting a profile never orphans stock/money.
  for v_usage in
    select * from public.allowance_usage
     where "allowanceId" = p_allowance_id and "shopId" = p_shop_id
     order by "createdAt" desc for update
  loop
    perform private.allowance_reverse_usage(v_usage, v_actor_name, v_actor_role, v_uid);
    insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
    values ('allowance_usage', v_usage.id, p_shop_id, to_jsonb(v_usage), v_uid,
            private.client_build(), 'allowance profile delete (usage reversed)');
    delete from public.allowance_usage where id = v_usage.id;
  end loop;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('employee_allowances', v_row.id, p_shop_id, to_jsonb(v_row), v_uid,
          private.client_build(), 'employee allowance delete (usage reversed first)');
  delete from public.employee_allowances where id = p_allowance_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'allowanceId', p_allowance_id);
end $$;


revoke all on function public.upsert_employee_allowance(
  text, uuid, text, text, numeric, text, integer, numeric, boolean, text, text, text,
  text, numeric, numeric) from public, anon;
grant execute on function public.upsert_employee_allowance(
  text, uuid, text, text, numeric, text, integer, numeric, boolean, text, text, text,
  text, numeric, numeric) to authenticated;


-- Delete usage (stock version): restores stock + payable reversal.
create or replace function public.delete_allowance_usage(
  p_usage_id text,
  p_shop_id uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row public.allowance_usage%rowtype;
  v_profile public.employee_allowances%rowtype;
  v_actor_name text; v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete allowance usage.' using errcode = '42501';
  end if;
  select * into v_row from public.allowance_usage
   where id = p_usage_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'usageId', p_usage_id);
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  perform private.allowance_reverse_usage(v_row, v_actor_name, v_actor_role, v_uid);
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('allowance_usage', v_row.id, p_shop_id, to_jsonb(v_row), v_uid,
          private.client_build(), 'allowance usage delete (stock restored)');
  delete from public.allowance_usage where id = p_usage_id and "shopId" = p_shop_id;
  select * into v_profile from public.employee_allowances where id = v_row."allowanceId";
  if found and v_profile."employeeKey" <> '' then
    perform private.allowance_recalculate_month(
      p_shop_id, v_profile."employeeKey",
      to_char(v_row."usageDate", 'YYYY-MM'),
      v_actor_name, v_actor_role, v_uid);
  end if;
  return jsonb_build_object('status', 'applied', 'usageId', p_usage_id, 'stockRestored', v_row."stockDeducted");
end $$;
revoke all on function public.delete_allowance_usage(text, uuid) from public, anon;
grant execute on function public.delete_allowance_usage(text, uuid) to authenticated;

-- One-time default-rate recalculation: Dec 2026 onward, every employee/month
-- with manual or legacy receipt usage. This makes Sabtain Dec 12 x Rs90 =
-- Rs1,080 on deploy instead of old Rs240/Rs4,650, and current month exact.
do $$
declare
  r record;
begin
  for r in
    select distinct a."shopId" as shop_id, a."employeeKey" as employee_key,
           m.month
      from public.employee_allowances a
      join lateral (
        select to_char(u."usageDate", 'YYYY-MM') as month
          from public.allowance_usage u
         where u."allowanceId" = a.id
           and u."usageDate" >= date '2026-12-01'
        union
        select to_char((s."saleDate" at time zone 'Asia/Karachi'), 'YYYY-MM')
          from public.sales s
         where s."shopId" = a."shopId"
           and s."customerId" = a."customerId"
           and s."paymentMethod" in ('credit', 'split')
           and (s."saleDate" at time zone 'Asia/Karachi') >= timestamp '2026-12-01'
      ) m on true
     where a."employeeKey" is not null and btrim(a."employeeKey") <> ''
  loop
    perform private.allowance_recalculate_month(
      r.shop_id, r.employee_key, r.month, null, null, null);
  end loop;
end $$;

commit;
