-- Created by Muse (Sheru) — Muse SQL 7: Employee allowances
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212070000_employee_allowances.sql
-- Employee monthly allowance (Sabtain / Talha) + manual usage entries.
--
-- User rules (12 Dec 2026): Sabtain and Talha are shop employees, each
-- allowed 20ml/month; Sabtain also 1 free coil/month; Talha 1 coil for
-- Rs 500/month. Allowance is PER SHOP (profile linked to that shop's
-- customer record; Sabtain has credit at both shops, so each shop keeps
-- its own profile/tracker until the user says otherwise).
--
-- User clarification (12 Dec 2026): Talha and Sabtain work in BOTH
-- shops, profiles are created in both shops with the same employeeKey
-- (shared identity, e.g. 'sabtain' / 'talha') and the same employee
-- code, so usage added in either shop counts toward one combined
-- 20ml / coil monthly allowance. Combined totals are read through
-- get_employee_allowance_combined(), which only crosses to shops
-- linked in shop_links. Employee code is a shop-internal convenience
-- code (not a bank PIN): stored only as sha256(shopId || ':' || code),
-- never returned by any RPC, admin sets/resets it.
--
-- Usage itself is mostly DERIVED in the app from the employee's
-- credit/split receipts (ml + coil items). allowance_usage rows are
-- only manual entries/corrections (coil handed over outside a sale).
-- Allowance usage is NOT a sale: code entry deducts stock (ml from
-- bottles / coil pieces) and writes an allowance usage row only. No
-- sale, no Rs 1 credit sale, no revenue/COGS. Within allowance: no
-- amount owed. Talha benefit coil (Rs 500) and over-allowance usage
-- are recorded as a manual credit "given" (employee payable, paid via
-- the normal credit payment flow) — still not a sale. Overuse mode
-- per profile: 'warn_record' (default, record + amount owed) or
-- 'block'. Historical Rs 1 credit sales are identified in the app and
-- cleaned up manually via Sales History delete (reverses stock+credit),
-- never auto-deleted here.
--
-- Accounting (user, 12 Dec 2026): allowance consumption is a NON-CASH
-- 'Employee Allowance' expense at COST price only, never sale price:
-- ml within allowance x product unitCostPerMl; Sabtain free coil =
-- coil costPrice; Talha coil = costPrice - Rs 500 payable (Rs 150 when
-- coil cost is 650), floored at 0. Over-allowance portion is employee
-- payable, not allowance expense. Cost missing/zero => expense Rs 0
-- with costMissing flag (no selling-price fallback). The expense row
-- has paidFromAccountId NULL and NO finance_transactions row, so Shop
-- Cash / online / bank balances and cash equivalents never move.
-- Direct edit/delete of an allowance expense is blocked by trigger;
-- edit/delete the allowance usage instead (reverses stock+expense+
-- payable atomically).
--
-- Writes: admin only, via RPCs. Reads: shop members (admin + cashier),
-- same pattern as bills/vendors. Delete archives to private.deleted_rows.
-- Additive only; safe to run more than once. One transaction.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null then
    raise exception 'apply earlier security migrations first';
  end if;
end $$;

create table if not exists public.employee_allowances (
  "id"                  text primary key,
  "shopId"              uuid not null references auth.users(id),
  "customerId"          text not null references public.customers("id"),
  "employeeName"        text not null check (coalesce(btrim("employeeName"), '') <> ''),
  "employeeKey"         text not null default '',
  "employeeCodeHash"    text,
  "codeSetAt"           timestamptz,
  "monthlyMlAllowance"  numeric not null default 20 check ("monthlyMlAllowance" >= 0),
  "coilBenefitType"     text not null default 'none'
                        check ("coilBenefitType" in ('free','discounted','none')),
  "coilMonthlyLimit"    integer not null default 1 check ("coilMonthlyLimit" >= 0),
  "coilPrice"           numeric not null default 0 check ("coilPrice" >= 0),
  "isActive"            boolean not null default true,
  "overuseMode"         text not null default 'warn_record'
                        check ("overuseMode" in ('warn_record','block')),
  "notes"               text,
  "actorName"           text,
  "actorRole"           text,
  "createdBy"           text,
  "createdAt"           timestamptz not null default now(),
  "updatedAt"           timestamptz not null default now()
);
-- One allowance profile per customer per shop.
create unique index if not exists employee_allowances_shop_customer_uidx
  on public.employee_allowances ("shopId", "customerId");
create index if not exists employee_allowances_key_idx
  on public.employee_allowances ("employeeKey") where "employeeKey" <> '';

create table if not exists public.allowance_usage (
  "id"            text primary key,
  "shopId"        uuid not null references auth.users(id),
  "allowanceId"   text not null references public.employee_allowances("id") on delete cascade,
  "customerId"    text not null references public.customers("id"),
  "usageDate"     date not null,
  "kind"          text not null check ("kind" in ('ml','coil')),
  "quantity"      numeric not null check ("quantity" > 0),
  "productId"     text references public.products("id"),
  "productName"   text,
  "stockDeducted" boolean not null default false,
  "bottleChanges" jsonb not null default '[]'::jsonb,
  "amountPayable" numeric not null default 0 check ("amountPayable" >= 0),
  "expenseId"     text,
  "allowanceExpenseAmount" numeric not null default 0 check ("allowanceExpenseAmount" >= 0),
  "costMissing"   boolean not null default false,
  "note"          text,
  "actorName"     text,
  "actorRole"     text,
  "createdBy"     text,
  "createdAt"     timestamptz not null default now(),
  "updatedAt"     timestamptz not null default now()
);
create index if not exists allowance_usage_shop_date_idx
  on public.allowance_usage ("shopId", "usageDate");
alter table public.allowance_usage
  add column if not exists "expenseId" text,
  add column if not exists "allowanceExpenseAmount" numeric not null default 0,
  add column if not exists "costMissing" boolean not null default false;
-- Link allowance-generated expenses back to their usage entry.
alter table public.expenses
  add column if not exists "allowanceUsageId" text;
create index if not exists expenses_allowance_usage_idx
  on public.expenses ("allowanceUsageId") where "allowanceUsageId" is not null;
create index if not exists allowance_usage_allowance_idx
  on public.allowance_usage ("allowanceId", "usageDate");

alter table public.employee_allowances enable row level security;
alter table public.allowance_usage     enable row level security;

drop policy if exists employee_allowances_select on public.employee_allowances;
create policy employee_allowances_select on public.employee_allowances
  for select using (private.is_shop_member("shopId"));
drop policy if exists allowance_usage_select on public.allowance_usage;
create policy allowance_usage_select on public.allowance_usage
  for select using (private.is_shop_member("shopId"));

grant select on table public.employee_allowances, public.allowance_usage
  to authenticated;

-- Create or edit an allowance profile (admin only). p_id null/empty =
-- create with a server id; existing profile for the customer is updated
-- instead of duplicated (unique shop+customer).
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
  p_overuse_mode text default 'warn_record'
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_existing public.employee_allowances%rowtype;
  v_actor_name text; v_actor_role text;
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
    -- Edit: keep the original row id whatever the client sent.
    update public.employee_allowances set
      "employeeName" = btrim(p_employee_name),
      "employeeKey" = lower(btrim(coalesce(nullif(btrim(coalesce(p_employee_key, '')), ''), v_existing."employeeKey", ''))),
      "monthlyMlAllowance" = greatest(coalesce(p_monthly_ml_allowance, 20), 0),
      "coilBenefitType" = coalesce(p_coil_benefit_type, 'none'),
      "coilMonthlyLimit" = greatest(coalesce(p_coil_monthly_limit, 1), 0),
      "coilPrice" = greatest(coalesce(p_coil_price, 0), 0),
      "isActive" = coalesce(p_is_active, true),
      "overuseMode" = case when p_overuse_mode in ('warn_record','block') then p_overuse_mode else "overuseMode" end,
      "notes" = nullif(btrim(coalesce(p_notes, '')), ''),
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = v_existing.id;
    return jsonb_build_object('status', 'applied', 'allowanceId', v_existing.id, 'created', false);
  end if;

  v_id := coalesce(v_id, gen_random_uuid()::text);
  insert into public.employee_allowances (
    id, "shopId", "customerId", "employeeName", "employeeKey", "monthlyMlAllowance",
    "coilBenefitType", "coilMonthlyLimit", "coilPrice", "isActive", "overuseMode", "notes",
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
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_actor_name, v_actor_role, v_uid::text
  ) on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'allowanceId', v_id);
  end if;
  return jsonb_build_object('status', 'applied', 'allowanceId', v_id, 'created', true);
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

revoke all on function public.upsert_employee_allowance(text, uuid, text, text, numeric, text, integer, numeric, boolean, text, text, text) from public, anon;
revoke all on function public.delete_employee_allowance(text, uuid) from public, anon;
grant execute on function public.upsert_employee_allowance(text, uuid, text, text, numeric, text, integer, numeric, boolean, text, text, text) to authenticated;
grant execute on function public.delete_employee_allowance(text, uuid) to authenticated;

-- Employee code: admin sets/resets; only the hash is stored and no RPC
-- ever returns it. Hash input includes shopId so the same code in both
-- shops hashes differently per shop, and lookup by code stays possible.
create or replace function public.set_employee_code(
  p_allowance_id text,
  p_shop_id uuid,
  p_code text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can set employee codes.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_code, ''))) < 4 then
    raise exception 'Employee code must be at least 4 characters.' using errcode = '22023';
  end if;
  v_hash := encode(sha256(convert_to(p_shop_id::text || ':' || btrim(p_code), 'UTF8')), 'hex');
  if exists (select 1 from public.employee_allowances
              where "shopId" = p_shop_id and "employeeCodeHash" = v_hash
                and id <> p_allowance_id) then
    raise exception 'That code is already used by another employee in this shop.' using errcode = '22023';
  end if;
  update public.employee_allowances
     set "employeeCodeHash" = v_hash, "codeSetAt" = now(), "updatedAt" = now()
   where id = p_allowance_id and "shopId" = p_shop_id;
  if not found then
    return jsonb_build_object('status', 'not_found', 'allowanceId', p_allowance_id);
  end if;
  return jsonb_build_object('status', 'applied', 'allowanceId', p_allowance_id, 'codeSet', true);
end $$;

-- Code entry step 1: identify the employee. Shop members (admin/cashier
-- at the counter) may verify; the code itself is never returned/logged.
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
    'coilMonthlyLimit', v_row."coilMonthlyLimit", 'coilPrice', v_row."coilPrice");
end $$;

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
      'isThisShop', a."shopId" = p_shop_id,
      'profile', jsonb_build_object(
        'id', a.id, 'customerId', a."customerId",
        'employeeName', a."employeeName", 'employeeKey', a."employeeKey",
        'monthlyMlAllowance', a."monthlyMlAllowance",
        'coilBenefitType', a."coilBenefitType",
        'coilMonthlyLimit', a."coilMonthlyLimit", 'coilPrice', a."coilPrice",
        'isActive', a."isActive", 'overuseMode', a."overuseMode", 'codeSet', a."employeeCodeHash" is not null),
      'manualUsage', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', u.id, 'allowanceId', u."allowanceId", 'customerId', u."customerId",
          'usageDate', u."usageDate", 'kind', u."kind", 'quantity', u."quantity",
          'productId', u."productId", 'productName', u."productName", 'stockDeducted', u."stockDeducted", 'amountPayable', u."amountPayable", 'allowanceExpenseAmount', u."allowanceExpenseAmount", 'costMissing', u."costMissing", 'expenseId', u."expenseId",
          'note', u."note") order by u."usageDate")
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

revoke all on function public.set_employee_code(text, uuid, text) from public, anon;
revoke all on function public.verify_employee_code(uuid, text) from public, anon;
revoke all on function public.get_employee_allowance_combined(uuid, text, text) from public, anon;
grant execute on function public.set_employee_code(text, uuid, text) to authenticated;
grant execute on function public.verify_employee_code(uuid, text) to authenticated;
grant execute on function public.get_employee_allowance_combined(uuid, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- Stock-deducting allowance usage (no sale). Helpers are private.
-- ---------------------------------------------------------------------

-- Combined month usage (manual + historical credit receipts) across
-- this shop and linked shops for one employeeKey. Used for overuse
-- checks inside the atomic record RPC.
create or replace function private.allowance_month_usage(
  p_shop_id uuid, p_employee_key text, p_month text
) returns table (ml_used numeric, coils_used numeric)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with shops as (
    select a.id as allowance_id, a."shopId" as shop_id, a."customerId" as customer_id
    from public.employee_allowances a
    where a."employeeKey" = lower(btrim(p_employee_key)) and p_employee_key <> ''
      and (a."shopId" = p_shop_id
           or exists (select 1 from public.shop_links l
                       where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                          or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
  ),
  manual as (
    select coalesce(sum(u."quantity") filter (where u."kind" = 'ml'), 0) as ml,
           coalesce(sum(u."quantity") filter (where u."kind" = 'coil'), 0) as coils
    from public.allowance_usage u join shops sh on sh.allowance_id = u."allowanceId"
    where to_char(u."usageDate", 'YYYY-MM') = p_month
  ),
  receipt_items as (
    select item
    from public.sales s
    join shops sh on sh.shop_id = s."shopId" and sh.customer_id = s."customerId"
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s."items") = 'array' then s."items" else '[]'::jsonb end) item
    where s."paymentMethod" in ('credit','split')
      and to_char((s."saleDate" at time zone 'Asia/Karachi'), 'YYYY-MM') = p_month
      -- Only count receipts that actually carried credit.
      and (s."paymentMethod" = 'credit'
           or coalesce((s."splitAmounts"->>'credit')::numeric, 0) > 0)
  ),
  derived as (
    select
      coalesce(sum(case
        when item->>'saleType' = 'refill'
          then coalesce((item->>'refillAmount')::numeric, 0) * coalesce((item->>'quantity')::numeric, 1)
        when item->>'saleType' = 'full_bottle'
          then coalesce((item->>'bottleSize')::numeric, 0) * coalesce((item->>'quantity')::numeric, 1)
        else 0 end), 0) as ml,
      coalesce(sum(case
        when lower(coalesce(item->>'category', '')) in ('coil','coils')
          or (coalesce(item->>'category', '') = ''
              and (item->>'productName') ~* '\m(coil|pod|cart)\M')
          then coalesce((item->>'quantity')::numeric, 1)
        else 0 end), 0) as coils
    from receipt_items
  )
  select (select ml from manual) + (select ml from derived),
         (select coils from manual) + (select coils from derived);
end $$;
revoke all on function private.allowance_month_usage(uuid, text, text) from public, anon, authenticated;

-- Deduct stock for one usage entry. ml: opened bottles first (oldest
-- opened), then closed (oldest created), mirroring src/lib/bottles.ts.
-- Returns bottleChanges jsonb for exact reversal. Raises on low stock.
create or replace function private.allowance_deduct_stock(
  p_shop_id uuid, p_product_id text, p_kind text, p_quantity numeric,
  p_employee_name text, p_actor_name text, p_actor_role text, p_uid uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_product public.products%rowtype;
  v_remaining numeric := p_quantity;
  v_bottle record;
  v_deduct numeric;
  v_changes jsonb := '[]'::jsonb;
  v_new_stock numeric;
begin
  select * into v_product from public.products
   where id = p_product_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Product not found in this shop.' using errcode = '22023';
  end if;
  if p_kind = 'ml' and lower(coalesce(v_product.category, '')) <> 'e-liquid' then
    raise exception 'ml allowance needs an e-liquid flavour.' using errcode = '22023';
  end if;
  if p_kind = 'coil' and lower(coalesce(v_product.category, '')) not in ('coil','coils') then
    raise exception 'Coil allowance needs a coil product.' using errcode = '22023';
  end if;
  if coalesce(v_product."stockQuantity", 0) < p_quantity then
    raise exception 'Not enough stock for %: % left, % needed.',
      v_product.name, coalesce(v_product."stockQuantity", 0), p_quantity
      using errcode = '22023';
  end if;

  if p_kind = 'ml' then
    for v_bottle in
      select * from public.bottles
       where "shopId" = p_shop_id and "productId" = p_product_id
         and status in ('opened','closed') and coalesce("remainingMl", 0) > 0
       order by case when status = 'opened' then 0 else 1 end,
                case when status = 'opened' then "openedDate" else "createdAt" end
                asc nulls first, id asc
       for update
    loop
      exit when v_remaining <= 0;
      v_deduct := least(v_bottle."remainingMl", v_remaining);
      v_changes := v_changes || jsonb_build_object(
        'id', v_bottle.id,
        'beforeRemaining', v_bottle."remainingMl",
        'beforeStatus', v_bottle.status,
        'beforeOpenedDate', v_bottle."openedDate",
        'afterRemaining', v_bottle."remainingMl" - v_deduct,
        'afterStatus', case when v_bottle."remainingMl" - v_deduct <= 0 then 'empty' else 'opened' end);
      update public.bottles set
        "remainingMl" = v_bottle."remainingMl" - v_deduct,
        status = case when v_bottle."remainingMl" - v_deduct <= 0 then 'empty' else 'opened' end,
        "openedDate" = case when v_bottle.status = 'closed' then now() else v_bottle."openedDate" end,
        "updatedAt" = now()
       where id = v_bottle.id;
      v_remaining := v_remaining - v_deduct;
    end loop;
    -- Legacy stock with no/insufficient bottle rows: product stock is
    -- still deducted below; bottleChanges records what was touched.
  end if;

  v_new_stock := coalesce(v_product."stockQuantity", 0) - p_quantity;
  update public.products set "stockQuantity" = v_new_stock, "updatedAt" = now()
   where id = p_product_id and "shopId" = p_shop_id;

  insert into public.inventory_logs (
    id, "shopId", "productId", "productName", action, type, change,
    "mlChange", "quantityChange", "previousStock", "newStock", "newStockMl",
    reason, notes, "actorName", "actorRole", "createdBy",
    "createdAt", "createdAtClient"
  ) values (
    gen_random_uuid()::text, p_shop_id, p_product_id, v_product.name,
    'allowance', 'allowance', -p_quantity,
    case when p_kind = 'ml' then -p_quantity else 0 end,
    case when p_kind = 'coil' then -p_quantity else 0 end,
    coalesce(v_product."stockQuantity", 0), v_new_stock,
    case when p_kind = 'ml' then v_new_stock else null end,
    'Employee allowance',
    p_employee_name || ' allowance ' || p_quantity || case when p_kind = 'ml' then 'ml' else ' coil' end || ' (no sale)',
    p_actor_name, p_actor_role, p_uid::text, now(), now()
  );
  return v_changes;
end $$;
revoke all on function private.allowance_deduct_stock(uuid, text, text, numeric, text, text, text, uuid) from public, anon, authenticated;

-- Reverse one usage entry: restore bottles exactly, product stock,
-- inventory log, and the payable credit row/balance if one was made.
create or replace function private.allowance_reverse_usage(
  p_usage public.allowance_usage,
  p_actor_name text, p_actor_role text, p_uid uuid
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_change jsonb;
  v_product_name text;
begin
  if p_usage."stockDeducted" and p_usage."productId" is not null then
    for v_change in select * from jsonb_array_elements(coalesce(p_usage."bottleChanges", '[]'::jsonb))
    loop
      update public.bottles set
        "remainingMl" = (v_change->>'beforeRemaining')::numeric,
        status = v_change->>'beforeStatus',
        "openedDate" = nullif(v_change->>'beforeOpenedDate', '')::timestamptz,
        "updatedAt" = now()
       where id = v_change->>'id' and "shopId" = p_usage."shopId";
    end loop;
    update public.products
       set "stockQuantity" = coalesce("stockQuantity", 0) + p_usage."quantity",
           "updatedAt" = now()
     where id = p_usage."productId" and "shopId" = p_usage."shopId"
     returning name into v_product_name;
    insert into public.inventory_logs (
      id, "shopId", "productId", "productName", action, type, change,
      "mlChange", "quantityChange", reason, notes,
      "actorName", "actorRole", "createdBy", "createdAt", "createdAtClient"
    ) values (
      gen_random_uuid()::text, p_usage."shopId", p_usage."productId",
      coalesce(v_product_name, p_usage."productName"),
      'allowance_reversal', 'allowance', p_usage."quantity",
      case when p_usage."kind" = 'ml' then p_usage."quantity" else 0 end,
      case when p_usage."kind" = 'coil' then p_usage."quantity" else 0 end,
      'Employee allowance reversal',
      'Allowance usage deleted/edited, stock restored (no sale)',
      p_actor_name, p_actor_role, p_uid::text, now(), now()
    );
  end if;
  -- Allowance expense (non-cash): remove it. The guard trigger allows
  -- this only inside an allowance reversal (session flag, txn-local).
  if p_usage."expenseId" is not null
     or exists (select 1 from public.expenses where "allowanceUsageId" = p_usage.id) then
    perform set_config('app.allowance_reversal', '1', true);
    delete from public.expenses
     where "allowanceUsageId" = p_usage.id or id = p_usage."expenseId";
    perform set_config('app.allowance_reversal', '', true);
  end if;
  -- Payable was a manual credit "given" row; remove it and its balance.
  if exists (select 1 from public.credits where id = 'allowance:' || p_usage.id) then
    delete from public.credits where id = 'allowance:' || p_usage.id;
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance", 0) - p_usage."amountPayable") * 100) / 100,
           "updatedAt" = now()
     where id = p_usage."customerId" and "shopId" = p_usage."shopId";
  end if;
end $$;
revoke all on function private.allowance_reverse_usage(public.allowance_usage, text, text, uuid) from public, anon, authenticated;

-- Record payable (Talha coil / overuse) as manual credit given — an
-- employee payable in the customer ledger, explicitly not a sale.
create or replace function private.allowance_record_payable(
  p_usage_id text, p_shop_id uuid, p_customer_id text,
  p_amount numeric, p_description text,
  p_actor_name text, p_actor_role text, p_uid uuid
) returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if coalesce(p_amount, 0) <= 0 then return; end if;
  insert into public.credits (
    id, "shopId", "customerId", "transactionType", amount, description,
    "actorName", "actorRole", "createdBy", "createdAt", "createdAtClient"
  ) values (
    'allowance:' || p_usage_id, p_shop_id, p_customer_id, 'given', p_amount,
    p_description, p_actor_name, p_actor_role, p_uid::text, now(), now()
  ) on conflict (id) do nothing;
  if found then
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance", 0) + p_amount) * 100) / 100,
           "updatedAt" = now()
     where id = p_customer_id and "shopId" = p_shop_id;
  end if;
end $$;
revoke all on function private.allowance_record_payable(text, uuid, text, numeric, text, text, text, uuid) from public, anon, authenticated;

-- Shared core: check allowance (combined), deduct stock, insert usage,
-- record payable. Caller has already authorised (code or admin).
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
  if p_kind = 'ml' then
    v_ml_over := greatest(0, coalesce(v_used.ml_used, 0) + p_quantity - p_profile."monthlyMlAllowance");
  else
    v_coils_over := greatest(0, coalesce(v_used.coils_used, 0) + p_quantity
      - case when p_profile."coilBenefitType" = 'none' then 0 else p_profile."coilMonthlyLimit" end);
  end if;
  if (v_ml_over > 0 or v_coils_over > 0) and p_profile."overuseMode" = 'block' then
    raise exception 'Allowance finished for % this month. Admin can change overuse mode or record manually.',
      p_profile."employeeName" using errcode = '22023';
  end if;

  -- Payable: benefit coil at coilPrice (Talha 500, Sabtain free 0);
  -- over-allowance ml at refill price/ml; over coil at selling price.
  if p_kind = 'coil' then
    v_amount := round((
      least(p_quantity, greatest(0,
        (case when p_profile."coilBenefitType" = 'none' then 0 else p_profile."coilMonthlyLimit" end)
        - coalesce(v_used.coils_used, 0))) * p_profile."coilPrice"
      + v_coils_over * coalesce(v_product."sellingPrice", 0)) * 100) / 100;
  elsif v_ml_over > 0 then
    v_price_per_ml := coalesce(nullif(v_product."pricePerMl", 0), 100);
    v_amount := round(v_ml_over * v_price_per_ml * 100) / 100;
  end if;

  -- Employee Allowance expense at COST only (user 12 Dec 2026):
  -- within-allowance portion only; over portion is payable, not
  -- expense. No selling-price fallback: cost missing => Rs 0 + flag.
  v_over_portion := least(p_quantity,
    case when p_kind = 'ml' then v_ml_over else v_coils_over end);
  v_within := p_quantity - v_over_portion;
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
    "amountPayable", "expenseId", "allowanceExpenseAmount", "costMissing",
    "note", "actorName", "actorRole", "createdBy"
  ) values (
    v_id, p_shop_id, p_profile.id, p_profile."customerId", p_usage_date,
    p_kind, p_quantity, p_product_id, v_product.name, true, v_changes,
    v_amount,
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
      || p_quantity || case when p_kind = 'ml' then 'ml over allowance' else ' coil' end
      || ' (not a sale)',
    p_actor_name, p_actor_role, p_uid);

  return jsonb_build_object(
    'status', 'applied', 'usageId', v_id, 'allowanceId', p_profile.id,
    'employeeName', p_profile."employeeName", 'employeeKey', p_profile."employeeKey",
    'kind', p_kind, 'quantity', p_quantity, 'productName', v_product.name,
    'amountPayable', v_amount, 'mlOver', v_ml_over, 'coilsOver', v_coils_over,
    'allowanceExpenseAmount', v_expense, 'costMissing', v_cost_missing,
    'expenseId', v_expense_id, 'stockDeducted', true);
end $$;
revoke all on function private.allowance_record_usage(uuid, public.employee_allowances, text, numeric, text, text, date, text, text, uuid, text) from public, anon, authenticated;

-- Code entry (stock version, replaces the earlier signature).
drop function if exists public.record_allowance_usage_by_code(uuid, text, text, numeric, text, text);
create or replace function public.record_allowance_usage_by_code(
  p_shop_id uuid,
  p_code text,
  p_kind text,
  p_quantity numeric,
  p_product_id text,
  p_note text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row public.employee_allowances%rowtype;
  v_actor_name text; v_actor_role text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if coalesce(p_kind, '') not in ('ml','coil') or coalesce(p_quantity, 0) <= 0 then
    raise exception 'Enter ml or coil quantity above zero.' using errcode = '22023';
  end if;
  select * into v_row from public.employee_allowances
   where "shopId" = p_shop_id and "isActive"
     and "employeeCodeHash" = encode(sha256(convert_to(p_shop_id::text || ':' || btrim(coalesce(p_code, '')), 'UTF8')), 'hex')
   for update;
  if not found then
    return jsonb_build_object('status', 'invalid_code');
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  return private.allowance_record_usage(
    p_shop_id, v_row, p_kind, p_quantity, p_product_id,
    coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Added by employee code (no sale)'),
    (now() at time zone 'Asia/Karachi')::date,
    v_actor_name, v_actor_role, v_uid);
end $$;
revoke all on function public.record_allowance_usage_by_code(uuid, text, text, numeric, text, text) from public, anon;
grant execute on function public.record_allowance_usage_by_code(uuid, text, text, numeric, text, text) to authenticated;

-- Admin manual usage (stock version): create deducts stock; edit
-- reverses the old entry then records the new one atomically.
drop function if exists public.upsert_allowance_usage(text, uuid, text, date, text, numeric, text, numeric, text);
create or replace function public.upsert_allowance_usage(
  p_id text,
  p_shop_id uuid,
  p_allowance_id text,
  p_usage_date date,
  p_kind text,
  p_quantity numeric,
  p_product_id text default null,
  p_note text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_profile public.employee_allowances%rowtype;
  v_old public.allowance_usage%rowtype;
  v_actor_name text; v_actor_role text;
  v_result jsonb;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can record allowance usage.' using errcode = '42501';
  end if;
  if coalesce(p_kind, '') not in ('ml','coil') or coalesce(p_quantity, 0) <= 0
     or p_usage_date is null then
    raise exception 'Enter kind, quantity above zero and date.' using errcode = '22023';
  end if;
  select * into v_profile from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop_id;
  if not found then
    raise exception 'Allowance profile not found in this shop.' using errcode = '22023';
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  if v_id is not null then
    select * into v_old from public.allowance_usage
     where id = v_id and "shopId" = p_shop_id for update;
    if found then
      perform private.allowance_reverse_usage(v_old, v_actor_name, v_actor_role, v_uid);
      delete from public.allowance_usage where id = v_id;
    end if;
  end if;
  v_result := private.allowance_record_usage(
    p_shop_id, v_profile, p_kind, p_quantity, p_product_id, p_note,
    p_usage_date, v_actor_name, v_actor_role, v_uid, v_id);
  return v_result || jsonb_build_object('created', v_old.id is null);
end $$;
revoke all on function public.upsert_allowance_usage(text, uuid, text, date, text, numeric, text, text) from public, anon;
grant execute on function public.upsert_allowance_usage(text, uuid, text, date, text, numeric, text, text) to authenticated;

-- Delete usage (stock version): restores stock + payable reversal.
create or replace function public.delete_allowance_usage(
  p_usage_id text,
  p_shop_id uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row public.allowance_usage%rowtype;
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
  return jsonb_build_object('status', 'applied', 'usageId', p_usage_id, 'stockRestored', v_row."stockDeducted");
end $$;
revoke all on function public.delete_allowance_usage(text, uuid) from public, anon;
grant execute on function public.delete_allowance_usage(text, uuid) to authenticated;


-- Allowance expenses are edited/deleted only via allowance usage
-- edit/delete (atomic stock+expense+payable reversal). Block direct
-- expense edit/delete RPCs and any other direct write.
create or replace function private.guard_allowance_expense()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old."allowanceUsageId" is not null
     and coalesce(current_setting('app.allowance_reversal', true), '') <> '1' then
    raise exception 'This is an Employee Allowance expense. Edit or delete the allowance usage entry instead (Customer Ledger / allowance tracker) so stock, expense and payable reverse together.'
      using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_allowance_expense() from public, anon, authenticated;
drop trigger if exists expenses_allowance_guard on public.expenses;
create trigger expenses_allowance_guard
  before update or delete on public.expenses
  for each row execute function private.guard_allowance_expense();

commit;
