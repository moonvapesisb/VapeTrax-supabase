-- Created by Muse (Sheru) — Muse SQL 10
-- Status: APPLIED LIVE in Supabase 12 Dec 2026 — stock transfer auto receivable/payable at last purchase price.
-- Additive/rerun-safe. Balance Sheet connection: sender Inter-shop Receivable
-- (Other Current Asset) and receiver Inter-shop Payable (Current Liability),
-- each with counterpartyShopId, posted in the same transaction as stock.
-- Transfer value uses last purchase price per unit/bottle, never weighted
-- average and never a manual amount. Missing last price blocks the transfer.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('public.transfer_stock(text,uuid,jsonb,text)') is null
     or to_regprocedure('public.preview_transfer(uuid,text[])') is null then
    raise exception 'apply 20261012200000_shop_links_and_transfers.sql first';
  end if;
  if to_regclass('public.bill_items') is null
     or to_regclass('public.expense_items') is null then
    raise exception 'apply Muse SQL 1-3 (bills/vendors and paid inventory expense) first';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'finance_accounts'
       and column_name = 'accountClass'
  ) then
    raise exception 'apply Muse SQL 9 (finance account classes) first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Last purchase price on products
-- ---------------------------------------------------------------------
alter table public.products
  add column if not exists "lastPurchasePrice" numeric,
  add column if not exists "lastPurchaseAt" timestamptz,
  add column if not exists "lastPurchaseSource" text,
  add column if not exists "lastPurchaseSourceId" text,
  add column if not exists "manualLastPurchasePrice" numeric,
  add column if not exists "manualLastPurchaseAt" timestamptz;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'products_last_purchase_price_check'
                    and conrelid = 'public.products'::regclass) then
    alter table public.products add constraint products_last_purchase_price_check
      check (
        ("lastPurchasePrice" is null or ("lastPurchasePrice" > 0
          and "lastPurchasePrice" <> 'NaN'::numeric
          and abs("lastPurchasePrice") <> 'Infinity'::numeric))
        and ("manualLastPurchasePrice" is null or ("manualLastPurchasePrice" > 0
          and "manualLastPurchasePrice" <> 'NaN'::numeric
          and abs("manualLastPurchasePrice") <> 'Infinity'::numeric))
      );
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'products_last_purchase_source_check'
                    and conrelid = 'public.products'::regclass) then
    alter table public.products add constraint products_last_purchase_source_check
      check ("lastPurchaseSource" is null or "lastPurchaseSource" in
        ('inventory_bill', 'inventory_expense', 'manual', 'stock_transfer'));
  end if;
end $$;

create index if not exists bill_items_product_idx
  on public.bill_items ("shopId", "productId", "createdAt" desc);
create index if not exists expense_items_product_idx
  on public.expense_items ("shopId", "productId", "createdAt" desc);

-- Recompute one product from remaining inventory purchase lines plus an
-- admin manual correction. Latest purchase date wins; a manual correction
-- wins a same-date tie. A later real purchase replaces the manual value.
create or replace function private.recompute_product_last_purchase_price(
  p_shop uuid, p_product_id text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_price numeric;
  v_at timestamptz;
  v_source text;
  v_source_id text;
begin
  if p_shop is null or p_product_id is null then return; end if;

  select c.price, c.at, c.source, c.source_id
    into v_price, v_at, v_source, v_source_id
    from (
      select bi."unitPrice" as price,
             b."billDate" as at,
             'inventory_bill'::text as source,
             b.id as source_id,
             0 as manual_priority,
             greatest(b."createdAt", bi."createdAt") as created_at
        from public.bill_items bi
        join public.bills b on b.id = bi."billId"
       where bi."shopId" = p_shop
         and bi."productId" = p_product_id
         and b."shopId" = p_shop
         and b.kind = 'inventory'
         and b.status <> 'void'
         and bi."unitPrice" > 0
      union all
      select ei."unitPrice",
             coalesce(e."expenseDate", e."createdAt"),
             'inventory_expense'::text,
             e.id,
             0,
             greatest(coalesce(e."createdAt", ei."createdAt"), ei."createdAt")
        from public.expense_items ei
        join public.expenses e on e.id = ei."expenseId"
       where ei."shopId" = p_shop
         and ei."productId" = p_product_id
         and e."shopId" = p_shop
         and ei."unitPrice" > 0
      union all
      select sti."lastPurchasePrice",
             st."createdAt",
             'stock_transfer'::text,
             st.id,
             0,
             st."createdAt"
        from public.stock_transfer_items sti
        join public.stock_transfers st on st.id = sti."transferId"
       where st."toShop" = p_shop
         and sti."toProductId" = p_product_id
         and st.status = 'completed'
         and sti."lastPurchasePrice" > 0
      union all
      select p."manualLastPurchasePrice",
             p."manualLastPurchaseAt",
             'manual'::text,
             p.id,
             1,
             p."manualLastPurchaseAt"
        from public.products p
       where p.id = p_product_id
         and p."shopId" = p_shop
         and p."manualLastPurchasePrice" > 0
         and p."manualLastPurchaseAt" is not null
    ) c
   order by c.at desc nulls last, c.manual_priority desc, c.created_at desc nulls last
   limit 1;

  perform set_config('vapetrax.last_price_internal', 'on', true);
  update public.products
     set "lastPurchasePrice" = case when v_price is null then null else round(v_price, 2) end,
         "lastPurchaseAt" = v_at,
         "lastPurchaseSource" = v_source,
         "lastPurchaseSourceId" = v_source_id
   where id = p_product_id and "shopId" = p_shop
     and ("lastPurchasePrice" is distinct from case when v_price is null then null else round(v_price, 2) end
       or "lastPurchaseAt" is distinct from v_at
       or "lastPurchaseSource" is distinct from v_source
       or "lastPurchaseSourceId" is distinct from v_source_id);
  perform set_config('vapetrax.last_price_internal', 'off', true);
end;
$$;

revoke all on function private.recompute_product_last_purchase_price(uuid, text)
  from public, anon, authenticated;

-- Cashiers must not change last-purchase fields directly. Internal
-- recompute/transfer updates and shop admins are allowed; the admin UI
-- uses set_product_last_purchase_price below.
create or replace function private.product_last_purchase_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new."lastPurchasePrice" is distinct from old."lastPurchasePrice"
      or new."lastPurchaseAt" is distinct from old."lastPurchaseAt"
      or new."lastPurchaseSource" is distinct from old."lastPurchaseSource"
      or new."lastPurchaseSourceId" is distinct from old."lastPurchaseSourceId"
      or new."manualLastPurchasePrice" is distinct from old."manualLastPurchasePrice"
      or new."manualLastPurchaseAt" is distinct from old."manualLastPurchaseAt")
     and coalesce(current_setting('vapetrax.last_price_internal', true), '') <> 'on'
     and private.transfer_shop_of_caller() is distinct from new."shopId" then
    raise exception 'Only the shop admin can change the last purchase price.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists products_last_purchase_guard on public.products;
create trigger products_last_purchase_guard
  before update of "lastPurchasePrice", "lastPurchaseAt", "lastPurchaseSource",
    "lastPurchaseSourceId", "manualLastPurchasePrice", "manualLastPurchaseAt"
  on public.products
  for each row execute function private.product_last_purchase_guard();

-- Purchase-line triggers cover create/edit/delete in Bills and Expenses,
-- including cascade deletes and bill void/date changes.
create or replace function private.purchase_item_last_price_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform private.recompute_product_last_purchase_price(old."shopId", old."productId");
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform private.recompute_product_last_purchase_price(new."shopId", new."productId");
    return new;
  end if;
  return old;
end;
$$;

drop trigger if exists bill_items_last_purchase_price on public.bill_items;
create trigger bill_items_last_purchase_price
  after insert or update or delete on public.bill_items
  for each row execute function private.purchase_item_last_price_trigger();

drop trigger if exists expense_items_last_purchase_price on public.expense_items;
create trigger expense_items_last_purchase_price
  after insert or update or delete on public.expense_items
  for each row execute function private.purchase_item_last_price_trigger();

create or replace function private.bill_last_price_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if new.kind is distinct from old.kind
     or new.status is distinct from old.status
     or new."billDate" is distinct from old."billDate" then
    for r in
      select distinct bi."shopId", bi."productId"
        from public.bill_items bi where bi."billId" = new.id
    loop
      perform private.recompute_product_last_purchase_price(r."shopId", r."productId");
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists bills_last_purchase_price on public.bills;
create trigger bills_last_purchase_price
  after update of kind, status, "billDate" on public.bills
  for each row execute function private.bill_last_price_trigger();

create or replace function private.expense_last_price_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if new."expenseDate" is distinct from old."expenseDate" then
    for r in
      select distinct ei."shopId", ei."productId"
        from public.expense_items ei where ei."expenseId" = new.id
    loop
      perform private.recompute_product_last_purchase_price(r."shopId", r."productId");
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists expenses_last_purchase_price on public.expenses;
create trigger expenses_last_purchase_price
  after update of "expenseDate" on public.expenses
  for each row execute function private.expense_last_price_trigger();

-- Admin manual correction. p_price null clears the manual correction and
-- recomputes from real purchase lines.
create or replace function public.set_product_last_purchase_price(
  p_product_id text,
  p_price numeric default null,
  p_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_shop uuid := private.transfer_shop_of_caller();
  v_p public.products%rowtype;
  v_at timestamptz := coalesce(p_at, now());
begin
  if v_shop is null then
    raise exception 'Only the shop admin can set the last purchase price.'
      using errcode = '42501';
  end if;
  if p_price is not null and (p_price <= 0 or p_price = 'NaN'::numeric
      or abs(p_price) = 'Infinity'::numeric) then
    raise exception 'Last purchase price must be above 0, or blank to clear the manual price.'
      using errcode = '22023';
  end if;
  if v_at > now() + interval '1 day' then
    raise exception 'Last purchase date cannot be in the future.' using errcode = '22023';
  end if;

  select * into v_p from public.products
   where id = p_product_id and "shopId" = v_shop
     and (to_jsonb(products) ->> 'deletedAt') is null
   for update;
  if not found then
    raise exception 'Product not found in this shop.' using errcode = '22023';
  end if;

  perform set_config('vapetrax.last_price_internal', 'on', true);
  update public.products
     set "manualLastPurchasePrice" = case when p_price is null then null else round(p_price, 2) end,
         "manualLastPurchaseAt" = case when p_price is null then null else v_at end,
         "updatedAt" = now()
   where id = p_product_id and "shopId" = v_shop;
  perform set_config('vapetrax.last_price_internal', 'off', true);

  perform private.recompute_product_last_purchase_price(v_shop, p_product_id);
  select * into v_p from public.products where id = p_product_id and "shopId" = v_shop;
  return jsonb_build_object(
    'productId', v_p.id,
    'lastPurchasePrice', v_p."lastPurchasePrice",
    'lastPurchaseAt', v_p."lastPurchaseAt",
    'lastPurchaseSource', v_p."lastPurchaseSource",
    'lastPurchaseSourceId', v_p."lastPurchaseSourceId");
end;
$$;

revoke all on function public.set_product_last_purchase_price(text, numeric, timestamptz)
  from public, anon;
grant execute on function public.set_product_last_purchase_price(text, numeric, timestamptz)
  to authenticated;

-- ---------------------------------------------------------------------
-- 2. Inter-shop receivable/payable accounts (Balance Sheet connection)
-- ---------------------------------------------------------------------
alter table public.finance_accounts
  add column if not exists "counterpartyShopId" uuid references auth.users(id);

do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'finance_accounts_counterparty_check'
                    and conrelid = 'public.finance_accounts'::regclass) then
    alter table public.finance_accounts
      add constraint finance_accounts_counterparty_check
      check ("counterpartyShopId" is null or "counterpartyShopId" <> "ownerShopId");
  end if;
end $$;

-- Short shop name for account names: Moon Vapes Hostel City -> Hostelcity,
-- Moon Vapes Barakahu / Bhara Kahu -> Barakahu, otherwise strip Moon Vapes.
create or replace function private.transfer_shop_short_name(p_shop uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_name text := private.transfer_shop_name(p_shop);
  v_norm text := regexp_replace(lower(coalesce(v_name, '')), '[^a-z0-9]+', ' ', 'g');
begin
  v_norm := btrim(regexp_replace(v_norm, '\s+', ' ', 'g'));
  if v_norm like '%hostel city%' or v_norm like '%hostelcity%' then
    return 'Hostelcity';
  end if;
  if v_norm like '%bhara kahu%' or v_norm like '%barakahu%' or v_norm like '%bhara%' then
    return 'Barakahu';
  end if;
  v_name := btrim(regexp_replace(coalesce(v_name, ''), '^\s*moon\s*vapes\s*[-–—:]?\s*', '', 'i'));
  if v_name = '' then v_name := private.transfer_shop_name(p_shop); end if;
  return left(v_name, 60);
end;
$$;

revoke all on function private.transfer_shop_short_name(uuid)
  from public, anon, authenticated;

-- Backfill the two known accounts by exact name/class through the shop link.
update public.finance_accounts a
   set "counterpartyShopId" = other.shop
  from (
    select a2.id as account_id,
           case when l."shopA" = a2."ownerShopId" then l."shopB" else l."shopA" end as shop
      from public.finance_accounts a2
      join public.shop_links l
        on l."shopA" = a2."ownerShopId" or l."shopB" = a2."ownerShopId"
     where a2."counterpartyShopId" is null
       and not a2."isArchived"
       and (
         (a2.name = 'Barakahu Receivable' and a2."accountClass" = 'otherCurrentAsset'
          and private.transfer_shop_short_name(
                case when l."shopA" = a2."ownerShopId" then l."shopB" else l."shopA" end) = 'Barakahu')
         or
         (a2.name = 'Hostelcity Payable' and a2."accountClass" = 'currentLiability'
          and private.transfer_shop_short_name(
                case when l."shopA" = a2."ownerShopId" then l."shopB" else l."shopA" end) = 'Hostelcity')
       )
  ) other
 where a.id = other.account_id
   and a."counterpartyShopId" is null;

do $$
declare
  v_dup text;
begin
  select string_agg(x, '; ') into v_dup
    from (
      select format('%s / %s / %s (%s accounts)', "ownerShopId", "counterpartyShopId",
                    "accountClass", count(*)) as x
        from public.finance_accounts
       where "counterpartyShopId" is not null and not "isArchived"
       group by "ownerShopId", "counterpartyShopId", "accountClass"
      having count(*) > 1
    ) d;
  if v_dup is not null then
    raise exception 'Duplicate active inter-shop accounts must be merged/archived first: %', v_dup;
  end if;
end $$;

create unique index if not exists finance_accounts_inter_shop_unique
  on public.finance_accounts ("ownerShopId", "counterpartyShopId", "accountClass")
  where "counterpartyShopId" is not null and not "isArchived";

-- Find or create the one active inter-shop account for owner+counterparty+class.
-- Existing account names are kept; missing accounts get the standard name.
create or replace function private.ensure_inter_shop_account(
  p_owner uuid, p_counterparty uuid, p_class text
)
returns public.finance_accounts
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_acc public.finance_accounts%rowtype;
  v_name text;
begin
  if p_class not in ('otherCurrentAsset', 'currentLiability') then
    raise exception 'Inter-shop account class must be otherCurrentAsset or currentLiability.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'vapetrax.inter_shop_account:' || p_owner::text || ':' || p_counterparty::text || ':' || p_class, 0));

  select * into v_acc
    from public.finance_accounts
   where "ownerShopId" = p_owner
     and "counterpartyShopId" = p_counterparty
     and "accountClass" = p_class
     and not "isArchived"
   order by "createdAt", id
   limit 1
   for update;
  if found then
    if v_acc."shareScope" <> 'shopOnly' then
      update public.finance_accounts
         set "shareScope" = 'shopOnly', "updatedAt" = now()
       where id = v_acc.id
      returning * into v_acc;
    end if;
    return v_acc;
  end if;

  v_name := private.transfer_shop_short_name(p_counterparty)
    || case when p_class = 'otherCurrentAsset' then ' Receivable' else ' Payable' end;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope",
    "counterpartyShopId", balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt"
  ) values (
    gen_random_uuid()::text, p_owner, p_owner, v_name, 'secondaryBank', p_class, 'shopOnly',
    p_counterparty, 0, false, false, now(), now()
  )
  returning * into v_acc;
  return v_acc;
end;
$$;

revoke all on function private.ensure_inter_shop_account(uuid, uuid, text)
  from public, anon, authenticated;

create or replace function private.inter_shop_account_name(
  p_owner uuid, p_counterparty uuid, p_class text
)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select a.name from public.finance_accounts a
      where a."ownerShopId" = p_owner
        and a."counterpartyShopId" = p_counterparty
        and a."accountClass" = p_class
        and not a."isArchived"
      order by a."createdAt", a.id limit 1),
    private.transfer_shop_short_name(p_counterparty)
      || case when p_class = 'otherCurrentAsset' then ' Receivable' else ' Payable' end);
$$;

revoke all on function private.inter_shop_account_name(uuid, uuid, text)
  from public, anon, authenticated;

-- Linked summary now carries counterpartyShopId for Balance Sheet mapping.
create or replace function public.get_linked_shops_finance_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop uuid := private.transfer_shop_of_caller();
  v_result jsonb;
begin
  if v_shop is null then
    raise exception 'Only a shop admin can see linked shop finance.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(branch order by branch ->> 'shopName'), '[]'::jsonb)
    into v_result
    from (
      select jsonb_build_object(
        'shopId', other.shop,
        'shopName', private.transfer_shop_name(other.shop),
        'shopCashBalance', coalesce((select a.balance from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'shopCash' and not a."isArchived" limit 1), 0),
        'shopCashOverdrawn', coalesce((select a."isOverdrawn" from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'shopCash' and not a."isArchived" limit 1), false),
        'primaryOnlineBalance', coalesce((select a.balance from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), 0),
        'primaryOnlineName', coalesce((select a.name from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), 'Primary Online'),
        'primaryOnlineOverdrawn', coalesce((select a."isOverdrawn" from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), false),
        'accounts', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', a.id, 'name', a.name, 'type', a.type,
            'accountClass', a."accountClass", 'shareScope', a."shareScope",
            'counterpartyShopId', a."counterpartyShopId",
            'balance', a.balance,
            'isOverdrawn', case when a."accountClass" = 'currentLiability'
                                then a.balance > 0 else a.balance < 0 end)
            order by case a."accountClass" when 'cash' then 0 when 'online' then 1
                       when 'otherCurrentAsset' then 2 else 3 end, lower(a.name))
            from public.finance_accounts a
           where a."ownerShopId" = other.shop and not a."isArchived"
        ), '[]'::jsonb),
        'cashOnlineTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" in ('cash', 'online')), 0),
        'otherCurrentAssetTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'otherCurrentAsset'), 0),
        'currentLiabilityTotal', coalesce((select sum(abs(a.balance)) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'currentLiability'), 0)
      ) as branch
      from (
        select case when l."shopA" = v_shop then l."shopB" else l."shopA" end as shop
          from public.shop_links l
         where l."shopA" = v_shop or l."shopB" = v_shop
      ) other
    ) branches;
  return v_result;
end;
$$;

revoke all on function public.get_linked_shops_finance_summary() from public, anon;
grant execute on function public.get_linked_shops_finance_summary() to authenticated;

-- ---------------------------------------------------------------------
-- 3. Transfer value / reversal columns and exact bottle tracking
-- ---------------------------------------------------------------------
alter table public.stock_transfers
  add column if not exists "totalValue" numeric,
  add column if not exists "postedTotal" numeric,
  add column if not exists "roundingDifference" numeric,
  add column if not exists "receivableAccountId" text references public.finance_accounts(id),
  add column if not exists "payableAccountId" text references public.finance_accounts(id),
  add column if not exists "receivableAccountName" text,
  add column if not exists "payableAccountName" text,
  add column if not exists "receivableBalanceAfter" numeric,
  add column if not exists "payableBalanceAfter" numeric,
  add column if not exists "reversedAt" timestamptz,
  add column if not exists "reversedBy" uuid,
  add column if not exists "reversedByName" text,
  add column if not exists "reversalReason" text;

alter table public.stock_transfer_items
  add column if not exists "lastPurchasePrice" numeric,
  add column if not exists "transferValue" numeric,
  add column if not exists "priceSource" text,
  add column if not exists "priceDate" timestamptz,
  add column if not exists "priceSourceId" text;

do $$
begin
  alter table public.stock_transfers drop constraint if exists stock_transfers_status;
  alter table public.stock_transfers
    add constraint stock_transfers_status check (status in ('completed', 'reversed'));
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'stock_transfers_value_check'
                    and conrelid = 'public.stock_transfers'::regclass) then
    alter table public.stock_transfers add constraint stock_transfers_value_check
      check (
        ("totalValue" is null or "totalValue" > 0)
        and ("postedTotal" is null or ("postedTotal" > 0 and "postedTotal" = trunc("postedTotal")))
      );
  end if;
end $$;

create table if not exists public.stock_transfer_bottles (
  "transferId" text not null references public.stock_transfers(id),
  "bottleId" text not null,
  "fromProductId" text not null,
  "toProductId" text not null,
  "wasCreated" boolean not null default false,
  primary key ("transferId", "bottleId")
);

alter table public.stock_transfer_bottles enable row level security;
revoke all on table public.stock_transfer_bottles from public, anon, authenticated;
grant select on table public.stock_transfer_bottles to authenticated;
drop policy if exists stock_transfer_bottles_select on public.stock_transfer_bottles;
create policy stock_transfer_bottles_select on public.stock_transfer_bottles
  for select to authenticated
  using (exists (select 1 from public.stock_transfers t
                  where t.id = stock_transfer_bottles."transferId"
                    and (private.is_shop_member(t."fromShop")
                      or private.is_shop_member(t."toShop"))));

-- Lines returned by transfer/reverse RPCs, with valuation.
create or replace function private.transfer_lines(p_transfer text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'fromProductId',  i."fromProductId",
           'toProductId',    i."toProductId",
           'productName',    i."productName",
           'toProductName',  i."toProductName",
           'category',       i.category,
           'quantity',       i.quantity,
           'mlPerUnit',      i."mlPerUnit",
           'stockMoved',     i."stockMoved",
           'costPerUnit',    i."costPerUnit",
           'lastPurchasePrice', i."lastPurchasePrice",
           'transferValue',  i."transferValue",
           'priceSource',    i."priceSource",
           'priceDate',      i."priceDate",
           'priceSourceId',  i."priceSourceId",
           'createdProduct', i."createdProduct",
           'matchedBy',      i."matchedBy",
           'bottlesMoved',   i."bottlesMoved",
           'bottlesCreated', i."bottlesCreated")
           order by i."fromProductId"), '[]'::jsonb)
    from public.stock_transfer_items i
   where i."transferId" = p_transfer;
$$;

revoke all on function private.transfer_lines(text) from public, anon, authenticated;

-- Backfill last purchase price now that transfer valuation columns exist.
-- First run backfills every product (the column is new). Reruns only fill
-- still-null values, so manual/transfer/purchase-maintained prices and
-- rerun idempotency are preserved.
do $$
declare
  r record;
begin
  for r in select p."shopId", p.id from public.products p where p."lastPurchasePrice" is null loop
    perform private.recompute_product_last_purchase_price(r."shopId", r.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 4. Preview with quantities and last-purchase valuation
-- ---------------------------------------------------------------------
create or replace function public.preview_transfer_v2(p_to_shop uuid, p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_src uuid := private.transfer_shop_of_caller();
  v_item jsonb;
  v_pid text;
  v_qty numeric;
  v_seen text[] := '{}'::text[];
  v_p public.products%rowtype;
  v_d public.products%rowtype;
  v_liquid boolean;
  v_size numeric;
  v_res jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_problem text;
  v_line_value numeric;
  v_total numeric := 0;
  v_missing text[] := '{}'::text[];
begin
  if v_src is null then
    raise exception 'Only a shop admin can transfer stock.' using errcode = '42501';
  end if;
  if p_to_shop is null or p_to_shop = v_src then
    raise exception 'Pick another shop to send the stock to.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.shop_links l
                  where l."shopA" = least(v_src, p_to_shop)
                    and l."shopB" = greatest(v_src, p_to_shop)) then
    raise exception 'These shops are not linked. Link them first on the Shop Transfers page.'
      using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Add at least one product to the transfer.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'At most 100 products per transfer.' using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(p_items) e loop
    v_pid := v_item ->> 'productId';
    v_qty := null;
    if jsonb_typeof(v_item -> 'quantity') in ('number', 'string') then
      begin
        v_qty := (v_item ->> 'quantity')::numeric;
      exception when others then
        v_qty := null;
      end;
    end if;

    if v_pid is null or btrim(v_pid) = '' then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'fromProductId', v_pid, 'quantity', v_qty,
        'problem', 'Every line needs a product.'));
      continue;
    end if;
    if v_pid = any(v_seen) then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'fromProductId', v_pid, 'quantity', v_qty,
        'problem', 'This product is listed twice. Put it on one line.'));
      continue;
    end if;
    v_seen := v_seen || v_pid;

    select * into v_p from public.products p
     where p.id = v_pid and p."shopId" = v_src
       and (to_jsonb(p) ->> 'deletedAt') is null;
    if not found then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'fromProductId', v_pid, 'quantity', v_qty,
        'problem', 'This product was not found in this shop.'));
      continue;
    end if;

    v_liquid := lower(btrim(coalesce(v_p.category, ''))) = 'e-liquid';
    v_size := case when v_liquid then private.transfer_bottle_ml(v_p."bottleSize") end;
    v_res := private.transfer_resolve_destination(
      v_src, v_p.id, v_p.name, v_p.category, v_liquid, v_size, p_to_shop);
    v_d := null;
    if v_res ->> 'productId' is not null then
      select * into v_d from public.products p
       where p.id = v_res ->> 'productId' and p."shopId" = p_to_shop;
    end if;

    v_problem := case
      when v_qty is null or v_qty <= 0 or v_qty > 10000 or v_qty <> trunc(v_qty)
        then 'Quantity must be a whole number from 1 to 10000.'
      when v_liquid and v_size is null
        then 'This e-liquid has no bottle size (ml). Set it on the Products page first.'
      when v_p."stockQuantity" is not null
           and private.transfer_finite(v_p."stockQuantity") is null
        then 'Its stock figure here is not a number. Correct its stock on the Stock page first.'
      when v_d.id is not null and v_d."stockQuantity" is not null
           and private.transfer_finite(v_d."stockQuantity") is null
        then format('Its stock figure at %s is not a number. Ask that shop to correct it first.',
                    private.transfer_shop_name(p_to_shop))
      when coalesce(private.transfer_finite(v_p."lastPurchasePrice"), 0) <= 0
        then format('No last purchase price for "%s". Add an inventory purchase or set Last Purchase Price in Products first. Weighted-average cost is not used for transfers.', v_p.name)
    end;

    if coalesce(private.transfer_finite(v_p."lastPurchasePrice"), 0) <= 0 then
      v_missing := v_missing || v_p.name;
    end if;

    v_line_value := case
      when v_qty is not null and v_qty > 0 and v_qty = trunc(v_qty)
           and coalesce(private.transfer_finite(v_p."lastPurchasePrice"), 0) > 0
      then round(v_qty * v_p."lastPurchasePrice", 2)
    end;
    if v_line_value is not null then
      v_total := v_total + v_line_value;
    end if;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'fromProductId', v_p.id,
      'productName', v_p.name,
      'category', v_p.category,
      'isLiquid', v_liquid,
      'bottleSize', v_size,
      'quantity', v_qty,
      'fromStock', greatest(coalesce(private.transfer_finite(v_p."stockQuantity"), 0), 0),
      'match', v_res ->> 'kind',
      'nameMatches', (v_res ->> 'nameMatches')::integer,
      'toProductId', v_d.id,
      'toProductName', v_d.name,
      'toStock', case when v_d.id is not null
                      then greatest(coalesce(private.transfer_finite(v_d."stockQuantity"), 0), 0) end,
      'toSellingPrice', private.transfer_finite(v_d."sellingPrice"),
      'toPricePerMl', private.transfer_finite(v_d."pricePerMl"),
      'newSellingPrice', case when v_d.id is null
                              then round(greatest(coalesce(private.transfer_finite(v_p."sellingPrice"), 0), 0)) end,
      'newPricePerMl', case when v_d.id is null
                            then round(greatest(coalesce(private.transfer_finite(v_p."pricePerMl"), 0), 0)) end,
      'lastPurchasePrice', private.transfer_finite(v_p."lastPurchasePrice"),
      'priceDate', v_p."lastPurchaseAt",
      'priceSource', v_p."lastPurchaseSource",
      'priceSourceId', v_p."lastPurchaseSourceId",
      'transferValue', v_line_value,
      'problem', v_problem));
  end loop;

  return jsonb_build_object(
    'toShopId', p_to_shop,
    'toShopName', private.transfer_shop_name(p_to_shop),
    'fromShopName', private.transfer_shop_name(v_src),
    'receivableAccountName', private.inter_shop_account_name(v_src, p_to_shop, 'otherCurrentAsset'),
    'payableAccountName', private.inter_shop_account_name(p_to_shop, v_src, 'currentLiability'),
    'totalValue', round(v_total, 2),
    'postedTotal', round(v_total),
    'roundingDifference', round(round(v_total) - v_total, 2),
    'missingLastPurchasePrice', to_jsonb(v_missing),
    'lines', v_lines);
end;
$$;

revoke all on function public.preview_transfer_v2(uuid, jsonb) from public, anon;
grant execute on function public.preview_transfer_v2(uuid, jsonb) to authenticated;

-- Old preview signature kept for compatibility; quantity defaults to 1.
create or replace function public.preview_transfer(p_to_shop uuid, p_product_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_items jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('productId', x, 'quantity', 1)
                            order by n), '[]'::jsonb)
    into v_items
    from unnest(coalesce(p_product_ids, '{}'::text[])) with ordinality as u(x, n)
   where x is not null;
  -- Dedupe while keeping first occurrence, as the old preview did.
  select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_items) with ordinality as e(value, ordinality)
   where e.ordinality = (
     select min(e2.ordinality)
       from jsonb_array_elements(v_items) with ordinality as e2(value, ordinality)
      where e2.value ->> 'productId' = e.value ->> 'productId');
  return public.preview_transfer_v2(p_to_shop, v_items);
end;
$$;

revoke all on function public.preview_transfer(uuid, text[]) from public, anon;
grant execute on function public.preview_transfer(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------
-- 5. Transfer stock + receivable/payable in one transaction
-- ---------------------------------------------------------------------
create or replace function public.transfer_stock(
  p_client_mutation_id text,
  p_to_shop uuid,
  p_items jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_src uuid := private.transfer_shop_of_caller();
  v_mid text := btrim(coalesce(p_client_mutation_id, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_now_iso text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_existing public.stock_transfers%rowtype;
  v_transfer text := gen_random_uuid()::text;
  v_src_name text;
  v_dst_name text;
  v_actor text;
  v_item jsonb;
  v_qty_raw numeric;
  v_qtys jsonb := '{}'::jsonb;
  v_ids text[];
  v_missing text;
  v_missing_price text;
  v_p public.products%rowtype;
  v_d public.products%rowtype;
  v_n integer;
  v_liquid boolean;
  v_size numeric;
  v_moved numeric;
  v_res jsonb;
  v_plan jsonb := '{}'::jsonb;
  v_dst_ids text[] := '{}'::text[];
  v_dst_id text;
  v_kind text;
  v_created boolean;
  v_src_before numeric;
  v_dst_before numeric;
  v_last_price numeric;
  v_line_value numeric;
  v_total_value numeric := 0;
  v_posted_total numeric;
  v_s_cost numeric;
  v_d_cost numeric;
  v_new_cost numeric;
  v_b_moved integer;
  v_b_new integer;
  v_detail text;
  v_item_summary text;
  v_receivable public.finance_accounts%rowtype;
  v_payable public.finance_accounts%rowtype;
  v_err_state text;
  v_err_msg text;
  v_err_detail text;
begin
  if v_src is null then
    raise exception 'Only a shop admin can transfer stock.' using errcode = '42501';
  end if;
  if v_mid = '' or length(v_mid) > 100 then
    raise exception 'A transfer id (clientMutationId, 1 to 100 characters) is required.'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('vapetrax.transfer.mutation:' || v_mid, 0));
  select * into v_existing from public.stock_transfers t where t."clientMutationId" = v_mid;
  if found then
    if v_existing."fromShop" <> v_src then
      raise exception 'This transfer id is already used by another shop.' using errcode = '42501';
    end if;
    return jsonb_build_object(
      'status', 'duplicate',
      'transferStatus', v_existing.status,
      'transferId', v_existing.id,
      'toShopName', v_existing."toShopName",
      'totalValue', v_existing."totalValue",
      'postedTotal', v_existing."postedTotal",
      'roundingDifference', v_existing."roundingDifference",
      'receivableAccountId', v_existing."receivableAccountId",
      'payableAccountId', v_existing."payableAccountId",
      'receivableAccountName', v_existing."receivableAccountName",
      'payableAccountName', v_existing."payableAccountName",
      'lines', private.transfer_lines(v_existing.id));
  end if;

  begin
    if p_to_shop is null or p_to_shop = v_src then
      raise exception 'Pick another shop to send the stock to.' using errcode = '22023';
    end if;
    perform private.transfer_lock_shops(v_src, p_to_shop);
    if not exists (select 1 from public.shop_links l
                    where l."shopA" = least(v_src, p_to_shop)
                      and l."shopB" = greatest(v_src, p_to_shop)) then
      raise exception 'These shops are not linked. Link them first on the Shop Transfers page.'
        using errcode = '42501';
    end if;

    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
      raise exception 'Add at least one product to the transfer.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_items) > 100 then
      raise exception 'At most 100 products per transfer.' using errcode = '22023';
    end if;
    for v_item in select e.value from jsonb_array_elements(p_items) e loop
      if jsonb_typeof(v_item) <> 'object'
         or jsonb_typeof(v_item -> 'productId') is distinct from 'string'
         or btrim(v_item ->> 'productId') = '' then
        raise exception 'Every line needs a productId.' using errcode = '22023';
      end if;
      v_qty_raw := null;
      if jsonb_typeof(v_item -> 'quantity') in ('number', 'string') then
        begin
          v_qty_raw := (v_item ->> 'quantity')::numeric;
        exception when others then
          v_qty_raw := null;
        end;
      end if;
      if v_qty_raw is null or v_qty_raw <= 0 or v_qty_raw > 10000
         or v_qty_raw <> trunc(v_qty_raw) then
        raise exception 'Quantity must be a whole number from 1 to 10000 (got % for product %).',
          coalesce(v_item ->> 'quantity', 'nothing'), v_item ->> 'productId'
          using errcode = '22023';
      end if;
      if v_qtys ? (v_item ->> 'productId') then
        raise exception 'Product % is listed twice. Put it on one line.',
          v_item ->> 'productId' using errcode = '22023';
      end if;
      v_qtys := v_qtys || jsonb_build_object(v_item ->> 'productId', v_qty_raw::integer);
    end loop;

    select array_agg(k order by k) into v_ids from jsonb_object_keys(v_qtys) k;
    perform 1 from public.products p
     where p."shopId" = v_src and p.id = any(v_ids)
     order by p.id for update;

    select string_agg(k, ', ' order by k) into v_missing
      from unnest(v_ids) k
     where not exists (select 1 from public.products p
                        where p.id = k and p."shopId" = v_src
                          and (to_jsonb(p) ->> 'deletedAt') is null);
    if v_missing is not null then
      raise exception 'Product not found in this shop: %. Nothing was transferred.',
        v_missing using errcode = '22023';
    end if;

    select string_agg(p.name, ', ' order by p.name) into v_missing_price
      from public.products p
     where p."shopId" = v_src and p.id = any(v_ids)
       and coalesce(private.transfer_finite(p."lastPurchasePrice"), 0) <= 0;
    if v_missing_price is not null then
      raise exception 'No last purchase price for: %. Add an inventory purchase or set Last Purchase Price in Products first. Weighted-average cost is not used for transfers. Nothing was transferred.',
        v_missing_price using errcode = '22023';
    end if;

    v_src_name := private.transfer_shop_name(v_src);
    v_dst_name := private.transfer_shop_name(p_to_shop);
    select coalesce(nullif(btrim(p.username), ''), 'Admin') into v_actor
      from public.profiles p where p.id = auth.uid();

    -- Phase 1: validate, value at last purchase price, resolve/create receiver.
    for v_p in
      select p.* from public.products p
       where p."shopId" = v_src and p.id = any(v_ids)
       order by p.id
    loop
      v_n := (v_qtys ->> v_p.id)::integer;
      v_liquid := lower(btrim(coalesce(v_p.category, ''))) = 'e-liquid';
      v_size := case when v_liquid then private.transfer_bottle_ml(v_p."bottleSize") end;
      if v_liquid and v_size is null then
        raise exception '"%" is an e-liquid without a bottle size (ml). Set its bottle size on the Products page first. Nothing was transferred.',
          v_p.name using errcode = '22023';
      end if;
      if v_p."stockQuantity" is not null
         and private.transfer_finite(v_p."stockQuantity") is null then
        raise exception 'The stock figure of "%" in this shop is not a number (%). Correct its stock on the Stock page first. Nothing was transferred.',
          v_p.name, v_p."stockQuantity" using errcode = '22023';
      end if;
      v_moved := case when v_liquid then v_n * v_size else v_n end;
      v_src_before := greatest(coalesce(v_p."stockQuantity", 0), 0);
      if v_src_before < v_moved then
        if v_liquid then
          raise exception 'Not enough stock of "%": % sealed bottle(s) = % ml asked, but only % ml is in stock. Nothing was transferred.',
            v_p.name, v_n, trim_scale(v_moved), trim_scale(v_src_before) using errcode = 'P0001';
        else
          raise exception 'Not enough stock of "%": % asked, but only % in stock. Nothing was transferred.',
            v_p.name, v_n, trim_scale(v_src_before) using errcode = 'P0001';
        end if;
      end if;

      v_last_price := round(v_p."lastPurchasePrice", 2);
      v_line_value := round(v_n * v_last_price, 2);
      v_total_value := v_total_value + v_line_value;

      v_res := private.transfer_resolve_destination(
        v_src, v_p.id, v_p.name, v_p.category, v_liquid, v_size, p_to_shop);
      v_dst_id := v_res ->> 'productId';
      v_created := v_dst_id is null;
      if v_created then
        v_dst_id := gen_random_uuid()::text;
        perform set_config('vapetrax.last_price_internal', 'on', true);
        insert into public.products (
          id, "shopId", name, category, brand, "bottleSize", unit,
          "costPrice", "sellingPrice", "pricePerMl", "unitCostPerMl",
          "lastPurchasePrice", "lastPurchaseAt", "lastPurchaseSource", "lastPurchaseSourceId",
          "minStockLevel", "lowStockAlert", "nicotineLevel", "stockQuantity",
          "createdAt", "updatedAt", "createdAtClient")
        values (
          v_dst_id, p_to_shop, v_p.name, v_p.category, v_p.brand, v_p."bottleSize", v_p.unit,
          v_last_price,
          round(greatest(coalesce(private.transfer_finite(v_p."sellingPrice"), 0), 0)),
          round(greatest(coalesce(private.transfer_finite(v_p."pricePerMl"), 0), 0)),
          case when v_liquid then round(v_last_price / v_size, 4) else 0 end,
          v_last_price, now(), 'stock_transfer', v_transfer,
          private.transfer_finite(v_p."minStockLevel"),
          private.transfer_finite(v_p."lowStockAlert"),
          private.transfer_finite(v_p."nicotineLevel"), 0,
          now(), now(), v_now_iso);
        perform set_config('vapetrax.last_price_internal', 'off', true);
      end if;

      v_plan := v_plan || jsonb_build_object(v_p.id, jsonb_build_object(
        'to', v_dst_id, 'kind', v_res ->> 'kind', 'created', v_created,
        'lastPurchasePrice', v_last_price, 'transferValue', v_line_value,
        'priceSource', v_p."lastPurchaseSource", 'priceDate', v_p."lastPurchaseAt",
        'priceSourceId', v_p."lastPurchaseSourceId"));
      v_dst_ids := v_dst_ids || v_dst_id;
    end loop;

    v_total_value := round(v_total_value, 2);
    v_posted_total := round(v_total_value);
    if v_posted_total < 1 then
      raise exception 'Transfer value Rs % is too small to post to receivable/payable (minimum Rs 1). Nothing was transferred.',
        trim_scale(v_total_value) using errcode = '22023';
    end if;

    perform 1 from public.products p
     where p."shopId" = p_to_shop and p.id = any(v_dst_ids)
     order by p.id for update;

    v_receivable := private.ensure_inter_shop_account(v_src, p_to_shop, 'otherCurrentAsset');
    v_payable := private.ensure_inter_shop_account(p_to_shop, v_src, 'currentLiability');
    perform 1 from public.finance_accounts
     where id in (v_receivable.id, v_payable.id) order by id for update;
    select * into v_receivable from public.finance_accounts where id = v_receivable.id;
    select * into v_payable from public.finance_accounts where id = v_payable.id;

    insert into public.stock_transfers (
      id, "clientMutationId", "fromShop", "toShop", "fromShopName", "toShopName",
      "createdBy", "createdByName", note, status, "lineCount",
      "totalValue", "postedTotal", "roundingDifference",
      "receivableAccountId", "payableAccountId",
      "receivableAccountName", "payableAccountName",
      "receivableBalanceAfter", "payableBalanceAfter")
    values (
      v_transfer, v_mid, v_src, p_to_shop, v_src_name, v_dst_name,
      auth.uid(), v_actor, left(v_note, 500), 'completed', cardinality(v_ids),
      v_total_value, v_posted_total, round(v_posted_total - v_total_value, 2),
      v_receivable.id, v_payable.id, v_receivable.name, v_payable.name,
      v_receivable.balance + v_posted_total, v_payable.balance - v_posted_total);

    select string_agg(format('%s x %s', (v_qtys ->> p.id)::integer, p.name), ', ' order by p.name)
      into v_item_summary
      from public.products p
     where p."shopId" = v_src and p.id = any(v_ids);

    -- Phase 2: move stock line by line.
    for v_p in
      select p.* from public.products p
       where p."shopId" = v_src and p.id = any(v_ids)
       order by p.id
    loop
      v_n := (v_qtys ->> v_p.id)::integer;
      v_liquid := lower(btrim(coalesce(v_p.category, ''))) = 'e-liquid';
      v_size := case when v_liquid then private.transfer_bottle_ml(v_p."bottleSize") end;
      v_moved := case when v_liquid then v_n * v_size else v_n end;
      v_src_before := greatest(coalesce(v_p."stockQuantity", 0), 0);
      v_dst_id := v_plan -> v_p.id ->> 'to';
      v_kind := v_plan -> v_p.id ->> 'kind';
      v_created := (v_plan -> v_p.id ->> 'created')::boolean;
      v_last_price := (v_plan -> v_p.id ->> 'lastPurchasePrice')::numeric;
      v_line_value := (v_plan -> v_p.id ->> 'transferValue')::numeric;

      update public.products
         set "stockQuantity" = v_src_before - v_moved, "updatedAt" = now()
       where id = v_p.id and "shopId" = v_src;

      select * into v_d from public.products p
       where p.id = v_dst_id and p."shopId" = p_to_shop;
      if not found or (to_jsonb(v_d) ->> 'deletedAt') is not null then
        raise exception 'The matching product at % changed during the transfer. Please try again.',
          v_dst_name using errcode = '40001';
      end if;
      if v_d."stockQuantity" is not null
         and private.transfer_finite(v_d."stockQuantity") is null then
        raise exception 'The stock figure of "%" at % is not a number. Ask that shop to correct its stock first. Nothing was transferred.',
          v_d.name, v_dst_name using errcode = '22023';
      end if;
      v_dst_before := greatest(coalesce(v_d."stockQuantity", 0), 0);

      -- Incoming inventory cost is last purchase price. Receiver weighted
      -- average is then recalculated from its existing pool + incoming value.
      if v_liquid then
        v_s_cost := v_last_price / v_size;
        v_d_cost := case
          when coalesce(private.transfer_finite(v_d."unitCostPerMl"), 0) > 0 then v_d."unitCostPerMl"
          when coalesce(private.transfer_finite(v_d."costPrice"), 0) > 0 then v_d."costPrice" / v_size
          else 0 end;
      else
        v_s_cost := v_last_price;
        v_d_cost := greatest(coalesce(private.transfer_finite(v_d."costPrice"), 0), 0);
      end if;

      perform set_config('vapetrax.last_price_internal', 'on', true);
      if v_created then
        update public.products
           set "stockQuantity" = v_dst_before + v_moved,
               "costPrice" = v_last_price,
               "unitCostPerMl" = case when v_liquid then round(v_last_price / v_size, 4)
                                      else "unitCostPerMl" end,
               "lastPurchasePrice" = v_last_price,
               "lastPurchaseAt" = now(),
               "lastPurchaseSource" = 'stock_transfer',
               "lastPurchaseSourceId" = v_transfer,
               "updatedAt" = now()
         where id = v_dst_id and "shopId" = p_to_shop;
      else
        v_new_cost := (v_dst_before * (case when v_d_cost > 0 then v_d_cost else v_s_cost end)
                       + v_moved * v_s_cost) / (v_dst_before + v_moved);
        if v_liquid then
          update public.products
             set "stockQuantity" = v_dst_before + v_moved,
                 "unitCostPerMl" = round(v_new_cost, 4),
                 "costPrice" = round(v_new_cost * v_size, 2),
                 "lastPurchasePrice" = v_last_price,
                 "lastPurchaseAt" = now(),
                 "lastPurchaseSource" = 'stock_transfer',
                 "lastPurchaseSourceId" = v_transfer,
                 "updatedAt" = now()
           where id = v_dst_id and "shopId" = p_to_shop;
        else
          update public.products
             set "stockQuantity" = v_dst_before + v_moved,
                 "costPrice" = round(v_new_cost, 2),
                 "lastPurchasePrice" = v_last_price,
                 "lastPurchaseAt" = now(),
                 "lastPurchaseSource" = 'stock_transfer',
                 "lastPurchaseSourceId" = v_transfer,
                 "updatedAt" = now()
           where id = v_dst_id and "shopId" = p_to_shop;
        end if;
      end if;
      perform set_config('vapetrax.last_price_internal', 'off', true);

      v_b_moved := 0;
      v_b_new := 0;
      if v_liquid then
        with moved as (
          update public.bottles b
             set "shopId" = p_to_shop, "productId" = v_dst_id, "updatedAt" = now()
           where b.id in (select x.id from public.bottles x
                           where x."shopId" = v_src
                             and x."productId" = v_p.id
                             and x.status = 'closed'
                             and x."bottleSize" = v_size
                             and x."remainingMl" = v_size
                             and (to_jsonb(x) ->> 'archivedAt') is null
                           order by x."createdAt" desc nulls last, x.id desc
                           limit v_n
                           for update)
          returning b.id)
        insert into public.stock_transfer_bottles
          ("transferId", "bottleId", "fromProductId", "toProductId", "wasCreated")
        select v_transfer, id, v_p.id, v_dst_id, false from moved;
        get diagnostics v_b_moved = row_count;
        v_b_new := v_n - v_b_moved;
        with created as (
          insert into public.bottles
            (id, "productId", "shopId", "bottleSize", "remainingMl", status, "createdAt", "updatedAt")
          select gen_random_uuid()::text, v_dst_id, p_to_shop, v_size, v_size,
                 'closed', now(), now()
            from generate_series(1, v_b_new)
          returning id)
        insert into public.stock_transfer_bottles
          ("transferId", "bottleId", "fromProductId", "toProductId", "wasCreated")
        select v_transfer, id, v_p.id, v_dst_id, true from created;
      end if;

      v_detail := case when v_liquid
        then format('%s sealed bottle(s) x %s ml = %s ml', v_n, v_size, trim_scale(v_moved))
        else format('%s piece(s)', v_n) end;
      insert into public.inventory_logs (
        id, "shopId", "productId", "productName", type, action,
        "quantityChange", "previousStock", "newStock", change, "mlChange", "newStockMl",
        reason, notes, "actorName", "userName", "actorRole",
        "createdAtClient", "createdAt", "createdBy", "refId")
      values
        (gen_random_uuid()::text, v_src, v_p.id, v_p.name, 'transfer_out', 'transfer_out',
         -v_n, v_src_before, v_src_before - v_moved, -v_moved,
         case when v_liquid then -v_moved end,
         case when v_liquid then v_src_before - v_moved end,
         left('Transfer to ' || v_dst_name, 200),
         left(format('Transfer %s: %s sent at last purchase price Rs %s = Rs %s. Receivable: %s.',
                     v_transfer, v_detail, trim_scale(v_last_price),
                     trim_scale(v_line_value), v_receivable.name)
              || coalesce(' - ' || v_note, ''), 1000),
         v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_transfer),
        (gen_random_uuid()::text, p_to_shop, v_dst_id, v_d.name, 'transfer_in', 'transfer_in',
         v_n, v_dst_before, v_dst_before + v_moved, v_moved,
         case when v_liquid then v_moved end,
         case when v_liquid then v_dst_before + v_moved end,
         left('Transfer from ' || v_src_name, 200),
         left(format('Transfer %s: %s received at last purchase price Rs %s = Rs %s. Payable: %s.',
                     v_transfer, v_detail, trim_scale(v_last_price),
                     trim_scale(v_line_value), v_payable.name)
              || case when v_created then ' (new product created)' else '' end
              || coalesce(' - ' || v_note, ''), 1000),
         v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_transfer);

      insert into public.product_links ("fromShop", "fromProductId", "toShop", "toProductId")
      values (v_src, v_p.id, p_to_shop, v_dst_id)
      on conflict ("fromShop", "fromProductId", "toShop") do update
        set "toProductId" = excluded."toProductId", "updatedAt" = now()
        where public.product_links."toProductId" is distinct from excluded."toProductId";
      insert into public.product_links ("fromShop", "fromProductId", "toShop", "toProductId")
      values (p_to_shop, v_dst_id, v_src, v_p.id)
      on conflict ("fromShop", "fromProductId", "toShop") do nothing;

      insert into public.stock_transfer_items (
        "transferId", "fromProductId", "toProductId", "productName", "toProductName", category,
        quantity, "mlPerUnit", "stockMoved", "costPerUnit",
        "lastPurchasePrice", "transferValue", "priceSource", "priceDate", "priceSourceId",
        "createdProduct", "matchedBy", "bottlesMoved", "bottlesCreated")
      values (
        v_transfer, v_p.id, v_dst_id, v_p.name, v_d.name, v_p.category,
        v_n, v_size, v_moved, v_last_price,
        v_last_price, v_line_value,
        v_plan -> v_p.id ->> 'priceSource',
        (v_plan -> v_p.id ->> 'priceDate')::timestamptz,
        v_plan -> v_p.id ->> 'priceSourceId',
        v_created, v_kind, v_b_moved, v_b_new);
    end loop;

    -- Accounting legs. Finance balances are whole rupees; exact total and
    -- rounding difference are stored on stock_transfers.
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
      type, direction, amount, "transferId", description, notes,
      "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt")
    values
      (v_transfer || ':stock-receivable', v_src, v_src, v_receivable.id, v_payable.id,
       'transferIn', 'in', v_posted_total, v_transfer,
       left(format('Stock transfer to %s — %s receivable', v_dst_name, v_receivable.name), 500),
       left(format('Stock transfer %s: %s. Exact value Rs %s at last purchase price; posted Rs %s.',
                   v_transfer, coalesce(v_item_summary, ''), trim_scale(v_total_value),
                   trim_scale(v_posted_total))
            || coalesce(' Note: ' || v_note, ''), 1000),
       v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
      (v_transfer || ':stock-payable', p_to_shop, p_to_shop, v_payable.id, v_receivable.id,
       'transferOut', 'out', v_posted_total, v_transfer,
       left(format('Stock transfer from %s — %s payable', v_src_name, v_payable.name), 500),
       left(format('Stock transfer %s: %s. Exact value Rs %s at last purchase price; posted Rs %s owed.',
                   v_transfer, coalesce(v_item_summary, ''), trim_scale(v_total_value),
                   trim_scale(v_posted_total))
            || coalesce(' Note: ' || v_note, ''), 1000),
       v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());

    return jsonb_build_object(
      'status', 'completed',
      'transferStatus', 'completed',
      'transferId', v_transfer,
      'toShopName', v_dst_name,
      'totalValue', v_total_value,
      'postedTotal', v_posted_total,
      'roundingDifference', round(v_posted_total - v_total_value, 2),
      'receivableAccountId', v_receivable.id,
      'payableAccountId', v_payable.id,
      'receivableAccountName', v_receivable.name,
      'payableAccountName', v_payable.name,
      'lines', private.transfer_lines(v_transfer));
  exception when others then
    get stacked diagnostics
      v_err_state = returned_sqlstate,
      v_err_msg = message_text,
      v_err_detail = pg_exception_detail;
    raise exception using
      errcode = v_err_state,
      message = v_err_msg,
      detail = coalesce(v_err_detail, ''),
      hint = 'transfer_not_applied';
  end;
end;
$$;

revoke all on function public.transfer_stock(text, uuid, jsonb, text) from public, anon;
grant execute on function public.transfer_stock(text, uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------
-- 6. Reverse a valued stock transfer (admin, guarded)
-- ---------------------------------------------------------------------
create or replace function public.reverse_stock_transfer(
  p_transfer_id text,
  p_reason text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := private.transfer_shop_of_caller();
  v_t public.stock_transfers%rowtype;
  v_actor text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_item public.stock_transfer_items%rowtype;
  v_src_p public.products%rowtype;
  v_dst_p public.products%rowtype;
  v_receivable public.finance_accounts%rowtype;
  v_payable public.finance_accounts%rowtype;
  v_liquid boolean;
  v_before_qty numeric;
  v_current_cost numeric;
  v_incoming_cost numeric;
  v_new_cost numeric;
  v_plan jsonb := '{}'::jsonb;
  v_bottle_count integer;
  v_bad_bottle text;
  v_now_iso text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if v_caller is null then
    raise exception 'Only a shop admin can reverse a stock transfer.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_transfer_id), '') = '' then
    raise exception 'Transfer id is required.' using errcode = '22023';
  end if;

  select * into v_t from public.stock_transfers where id = p_transfer_id;
  if not found then
    raise exception 'Stock transfer not found.' using errcode = '22023';
  end if;
  if v_caller not in (v_t."fromShop", v_t."toShop") then
    raise exception 'Only an admin of one of the two shops can reverse this transfer.'
      using errcode = '42501';
  end if;

  perform private.transfer_lock_shops(v_t."fromShop", v_t."toShop");
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if v_t.status = 'reversed' then
    return jsonb_build_object(
      'status', 'duplicate', 'transferStatus', 'reversed', 'transferId', v_t.id,
      'totalValue', v_t."totalValue", 'postedTotal', v_t."postedTotal",
      'receivableAccountName', v_t."receivableAccountName",
      'payableAccountName', v_t."payableAccountName",
      'lines', private.transfer_lines(v_t.id));
  end if;
  if v_t."totalValue" is null or v_t."postedTotal" is null
     or v_t."receivableAccountId" is null or v_t."payableAccountId" is null then
    raise exception 'This is an old stock-only transfer with no receivable/payable value, so it cannot be reversed automatically.'
      using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(p.username), ''), 'Admin') into v_actor
    from public.profiles p where p.id = auth.uid();

  perform 1 from public.products
   where ("shopId" = v_t."fromShop" and id in (
            select "fromProductId" from public.stock_transfer_items where "transferId" = v_t.id))
      or ("shopId" = v_t."toShop" and id in (
            select "toProductId" from public.stock_transfer_items where "transferId" = v_t.id))
   order by "shopId", id for update;
  perform 1 from public.finance_accounts
   where id in (v_t."receivableAccountId", v_t."payableAccountId")
   order by id for update;
  select * into v_receivable from public.finance_accounts where id = v_t."receivableAccountId";
  select * into v_payable from public.finance_accounts where id = v_t."payableAccountId";
  if v_receivable.id is null or v_payable.id is null
     or v_receivable."isArchived" or v_payable."isArchived" then
    raise exception 'Receivable/payable account is missing or archived; reversal blocked.'
      using errcode = '22023';
  end if;
  if v_receivable.balance < v_t."postedTotal" then
    raise exception 'Cannot reverse: % balance is Rs %, less than this transfer Rs %. It may already be settled.',
      v_receivable.name, trim_scale(v_receivable.balance), trim_scale(v_t."postedTotal")
      using errcode = '22023';
  end if;
  if v_payable.balance > -v_t."postedTotal" then
    raise exception 'Cannot reverse: % owed is Rs %, less than this transfer Rs %. It may already be settled.',
      v_payable.name, trim_scale(abs(v_payable.balance)), trim_scale(v_t."postedTotal")
      using errcode = '22023';
  end if;
  -- Balance immediately after this transfer posted: a later settlement
  -- (even against an older balance) drops below it and blocks reversal.
  if v_t."receivableBalanceAfter" is not null
     and v_receivable.balance < v_t."receivableBalanceAfter" then
    raise exception 'Cannot reverse: % balance is Rs %, below Rs % after this transfer. It may already be settled or changed.',
      v_receivable.name, trim_scale(v_receivable.balance),
      trim_scale(v_t."receivableBalanceAfter") using errcode = '22023';
  end if;
  if v_t."payableBalanceAfter" is not null
     and v_payable.balance > v_t."payableBalanceAfter" then
    raise exception 'Cannot reverse: % owed is Rs %, below Rs % owed after this transfer. It may already be settled or changed.',
      v_payable.name, trim_scale(abs(v_payable.balance)),
      trim_scale(abs(v_t."payableBalanceAfter")) using errcode = '22023';
  end if;

  -- Validate every line before changing anything.
  for v_item in
    select * from public.stock_transfer_items
     where "transferId" = v_t.id order by "fromProductId"
  loop
    select * into v_src_p from public.products
     where id = v_item."fromProductId" and "shopId" = v_t."fromShop";
    select * into v_dst_p from public.products
     where id = v_item."toProductId" and "shopId" = v_t."toShop";
    if v_src_p.id is null or v_dst_p.id is null
       or (to_jsonb(v_src_p) ->> 'deletedAt') is not null
       or (to_jsonb(v_dst_p) ->> 'deletedAt') is not null then
      raise exception 'Cannot reverse "%": product is missing or archived in one shop.',
        coalesce(v_item."productName", v_item."fromProductId") using errcode = '22023';
    end if;
    if private.transfer_finite(v_dst_p."stockQuantity") is null
       or greatest(coalesce(v_dst_p."stockQuantity", 0), 0) < v_item."stockMoved" then
      raise exception 'Cannot reverse "%": receiver stock is % but transfer moved %. Some stock may already be sold.',
        v_item."productName", trim_scale(greatest(coalesce(v_dst_p."stockQuantity", 0), 0)),
        trim_scale(v_item."stockMoved") using errcode = '22023';
    end if;

    v_liquid := v_item."mlPerUnit" is not null;
    if v_liquid then
      select count(*)::integer into v_bottle_count
        from public.stock_transfer_bottles
       where "transferId" = v_t.id and "fromProductId" = v_item."fromProductId";
      if v_bottle_count <> v_item.quantity then
        raise exception 'Cannot reverse "%": exact sealed bottles for this transfer were not tracked.',
          v_item."productName" using errcode = '22023';
      end if;
      select stb."bottleId" into v_bad_bottle
        from public.stock_transfer_bottles stb
        left join public.bottles b on b.id = stb."bottleId"
       where stb."transferId" = v_t.id
         and stb."fromProductId" = v_item."fromProductId"
         and (b.id is null or b."shopId" <> v_t."toShop"
              or b."productId" <> v_item."toProductId"
              or b.status <> 'closed'
              or b."bottleSize" <> v_item."mlPerUnit"
              or b."remainingMl" <> v_item."mlPerUnit"
              or (to_jsonb(b) ->> 'archivedAt') is not null)
       limit 1;
      if v_bad_bottle is not null then
        raise exception 'Cannot reverse "%": a transferred sealed bottle was opened, sold or changed.',
          v_item."productName" using errcode = '22023';
      end if;
    end if;

    v_before_qty := greatest(coalesce(v_dst_p."stockQuantity", 0), 0) - v_item."stockMoved";
    if v_liquid then
      v_current_cost := case
        when coalesce(private.transfer_finite(v_dst_p."unitCostPerMl"), 0) > 0
          then v_dst_p."unitCostPerMl"
        when coalesce(private.transfer_finite(v_dst_p."costPrice"), 0) > 0
          then v_dst_p."costPrice" / v_item."mlPerUnit"
        else 0 end;
      v_incoming_cost := v_item."lastPurchasePrice" / v_item."mlPerUnit";
    else
      v_current_cost := greatest(coalesce(private.transfer_finite(v_dst_p."costPrice"), 0), 0);
      v_incoming_cost := v_item."lastPurchasePrice";
    end if;

    if v_before_qty > 0 then
      v_new_cost := (greatest(coalesce(v_dst_p."stockQuantity", 0), 0) * v_current_cost
                     - v_item."stockMoved" * v_incoming_cost) / v_before_qty;
      if v_new_cost < -0.01 then
        raise exception 'Cannot reverse "%": receiver cost changed since transfer and reversing would make cost negative.',
          v_item."productName" using errcode = '22023';
      end if;
      v_new_cost := greatest(v_new_cost, 0);
    else
      v_new_cost := 0;
    end if;

    v_plan := v_plan || jsonb_build_object(v_item."fromProductId", jsonb_build_object(
      'beforeQty', v_before_qty, 'newCost', v_new_cost,
      'srcBefore', greatest(coalesce(v_src_p."stockQuantity", 0), 0),
      'dstBefore', greatest(coalesce(v_dst_p."stockQuantity", 0), 0)));
  end loop;

  -- Mark reversed first so last-price recompute excludes this transfer.
  update public.stock_transfers
     set status = 'reversed', "reversedAt" = now(), "reversedBy" = auth.uid(),
         "reversedByName" = v_actor, "reversalReason" = left(v_reason, 500)
   where id = v_t.id;

  for v_item in
    select * from public.stock_transfer_items
     where "transferId" = v_t.id order by "fromProductId"
  loop
    v_liquid := v_item."mlPerUnit" is not null;
    v_before_qty := (v_plan -> v_item."fromProductId" ->> 'beforeQty')::numeric;
    v_new_cost := (v_plan -> v_item."fromProductId" ->> 'newCost')::numeric;

    update public.products
       set "stockQuantity" = (v_plan -> v_item."fromProductId" ->> 'srcBefore')::numeric
                             + v_item."stockMoved",
           "updatedAt" = now()
     where id = v_item."fromProductId" and "shopId" = v_t."fromShop";

    perform set_config('vapetrax.last_price_internal', 'on', true);
    if v_liquid then
      update public.products
         set "stockQuantity" = v_before_qty,
             "unitCostPerMl" = round(v_new_cost, 4),
             "costPrice" = round(v_new_cost * v_item."mlPerUnit", 2),
             "updatedAt" = now()
       where id = v_item."toProductId" and "shopId" = v_t."toShop";
    else
      update public.products
         set "stockQuantity" = v_before_qty,
             "costPrice" = round(v_new_cost, 2),
             "updatedAt" = now()
       where id = v_item."toProductId" and "shopId" = v_t."toShop";
    end if;
    perform set_config('vapetrax.last_price_internal', 'off', true);

    if v_liquid then
      update public.bottles b
         set "shopId" = v_t."fromShop", "productId" = v_item."fromProductId",
             "updatedAt" = now()
        from public.stock_transfer_bottles stb
       where stb."transferId" = v_t.id
         and stb."fromProductId" = v_item."fromProductId"
         and not stb."wasCreated"
         and b.id = stb."bottleId";
      delete from public.bottles b
       using public.stock_transfer_bottles stb
       where stb."transferId" = v_t.id
         and stb."fromProductId" = v_item."fromProductId"
         and stb."wasCreated"
         and b.id = stb."bottleId";
    end if;

    perform private.recompute_product_last_purchase_price(v_t."toShop", v_item."toProductId");

    insert into public.inventory_logs (
      id, "shopId", "productId", "productName", type, action,
      "quantityChange", "previousStock", "newStock", change, "mlChange", "newStockMl",
      reason, notes, "actorName", "userName", "actorRole",
      "createdAtClient", "createdAt", "createdBy", "refId")
    values
      (gen_random_uuid()::text, v_t."fromShop", v_item."fromProductId", v_item."productName",
       'transfer_reversal_in', 'transfer_reversal_in', v_item.quantity,
       (v_plan -> v_item."fromProductId" ->> 'srcBefore')::numeric,
       (v_plan -> v_item."fromProductId" ->> 'srcBefore')::numeric + v_item."stockMoved",
       v_item."stockMoved",
       case when v_liquid then v_item."stockMoved" end,
       case when v_liquid then (v_plan -> v_item."fromProductId" ->> 'srcBefore')::numeric + v_item."stockMoved" end,
       left('Transfer reversal from ' || coalesce(v_t."toShopName", 'linked shop'), 200),
       left(format('Transfer %s reversed: stock returned. Receivable %s reduced by Rs %s.',
                   v_t.id, v_receivable.name, trim_scale(v_t."postedTotal"))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_t.id),
      (gen_random_uuid()::text, v_t."toShop", v_item."toProductId", v_item."toProductName",
       'transfer_reversal_out', 'transfer_reversal_out', -v_item.quantity,
       (v_plan -> v_item."fromProductId" ->> 'dstBefore')::numeric,
       v_before_qty, -v_item."stockMoved",
       case when v_liquid then -v_item."stockMoved" end,
       case when v_liquid then v_before_qty end,
       left('Transfer reversal to ' || coalesce(v_t."fromShopName", 'linked shop'), 200),
       left(format('Transfer %s reversed: stock returned. Payable %s reduced by Rs %s.',
                   v_t.id, v_payable.name, trim_scale(v_t."postedTotal"))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_t.id);
  end loop;

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", description, notes,
    "referenceId", "referenceType", "actorName", "actorRole",
    "createdBy", "occurredAt", "createdAt", "updatedAt")
  values
    (v_t.id || ':reversal-receivable', v_t."fromShop", v_t."fromShop",
     v_receivable.id, v_payable.id, 'transferOut', 'out', v_t."postedTotal",
     v_t.id || ':reversal',
     left(format('Stock transfer reversal — %s receivable reversed', v_receivable.name), 500),
     left(format('Reversal of stock transfer %s. Exact value Rs %s; posted Rs %s.',
                 v_t.id, trim_scale(v_t."totalValue"), trim_scale(v_t."postedTotal"))
          || coalesce(' Reason: ' || v_reason, ''), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
    (v_t.id || ':reversal-payable', v_t."toShop", v_t."toShop",
     v_payable.id, v_receivable.id, 'transferIn', 'in', v_t."postedTotal",
     v_t.id || ':reversal',
     left(format('Stock transfer reversal — %s payable reversed', v_payable.name), 500),
     left(format('Reversal of stock transfer %s. Exact value Rs %s; posted Rs %s owed reversed.',
                 v_t.id, trim_scale(v_t."totalValue"), trim_scale(v_t."postedTotal"))
          || coalesce(' Reason: ' || v_reason, ''), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());

  return jsonb_build_object(
    'status', 'reversed', 'transferStatus', 'reversed', 'transferId', v_t.id,
    'totalValue', v_t."totalValue", 'postedTotal', v_t."postedTotal",
    'receivableAccountName', v_receivable.name,
    'payableAccountName', v_payable.name,
    'lines', private.transfer_lines(v_t.id));
end;
$$;

revoke all on function public.reverse_stock_transfer(text, text) from public, anon;
grant execute on function public.reverse_stock_transfer(text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
