-- Created by Muse (Sheru) — Muse SQL 31: Stock-transfer inter-shop netting + repair
-- Status: Not run yet.
-- =====================================================================
-- User report 19 Dec 2026: G4 Mini moved Barakahu -> Hostelcity (Rs 2,150)
-- but Hostelcity receivable ledger and Barakahu payable ledger did not
-- move. Root cause: transfer_stock (Muse SQL 10) always posted gross to
-- the sender-claim pair, creating Barakahu Payable (Hostelcity) /
-- Hostelcity Receivable (Barakahu) instead of netting against the
-- existing Barakahu-owes-Hostelcity balance (Rs 122,735).
--
-- Fix: a transfer first offsets the opposite inter-shop pair
-- (receiver receivable from sender + sender payable to receiver) by
-- min(postedTotal, both opposite balances); only the remainder posts to
-- (and only then creates) the sender-claim pair. Offset/remainder legs
-- are stored on stock_transfers so reversal reverses every leg exactly.
-- Preview shows the net effect. repair_stock_transfer_netting converts
-- an already-posted gross transfer (e.g. the G4 Mini Rs 2,150) to netted
-- form with four offsetting finance transactions, admin-only and
-- idempotent; no stock/cash/sale/expense effect.
--
-- Run after Muse SQL 29 and 30 (filename order). Safe to run more than
-- once. Never run Muse SQL 10 alone again after this (it would restore
-- gross posting).
-- =====================================================================

begin;

alter table public.stock_transfers
  add column if not exists "offsetTotal" numeric not null default 0,
  add column if not exists "remainderTotal" numeric,
  add column if not exists "offsetReceivableAccountId" text references public.finance_accounts(id),
  add column if not exists "offsetPayableAccountId" text references public.finance_accounts(id),
  add column if not exists "offsetReceivableAccountName" text,
  add column if not exists "offsetPayableAccountName" text,
  add column if not exists "offsetReceivableBalanceAfter" numeric,
  add column if not exists "offsetPayableBalanceAfter" numeric,
  add column if not exists "nettingRepairedAt" timestamptz,
  add column if not exists "nettingRepairedBy" uuid,
  add column if not exists "nettingRepairTotal" numeric not null default 0,
  add column if not exists "nettingRepairCount" integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'stock_transfers_netting_check'
                    and conrelid = 'public.stock_transfers'::regclass) then
    alter table public.stock_transfers add constraint stock_transfers_netting_check
      check ("offsetTotal" >= 0
             and ("remainderTotal" is null or "remainderTotal" >= 0)
             and "nettingRepairTotal" >= 0 and "nettingRepairCount" >= 0);
  end if;
end $$;

-- Legacy gross rows: remainder is the whole posted total.
update public.stock_transfers
   set "remainderTotal" = "postedTotal" - coalesce("offsetTotal", 0)
 where "postedTotal" is not null and "remainderTotal" is null;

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
  v_off_recv public.finance_accounts%rowtype;
  v_off_pay public.finance_accounts%rowtype;
  v_offset numeric := 0;
  v_remainder numeric := 0;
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

  -- Netting preview (Muse SQL 31): value first offsets the opposite
  -- inter-shop pair (receiver receivable from sender / sender payable to
  -- receiver); only the remainder creates/grows the sender-claim pair.
  select * into v_off_recv from public.finance_accounts a
   where a."ownerShopId" = p_to_shop and a."counterpartyShopId" = v_src
     and a."accountClass" = 'otherCurrentAsset' and not a."isArchived"
   order by a."createdAt", a.id limit 1;
  select * into v_off_pay from public.finance_accounts a
   where a."ownerShopId" = v_src and a."counterpartyShopId" = p_to_shop
     and a."accountClass" = 'currentLiability' and not a."isArchived"
   order by a."createdAt", a.id limit 1;
  if v_off_recv.id is not null and v_off_pay.id is not null then
    v_offset := least(round(v_total),
                      floor(greatest(coalesce(v_off_recv.balance, 0), 0)),
                      floor(greatest(coalesce(-v_off_pay.balance, 0), 0)));
  end if;
  v_remainder := round(v_total) - v_offset;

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
    'offsetTotal', v_offset,
    'remainderTotal', v_remainder,
    'netting', jsonb_build_object(
      'offsetTotal', v_offset,
      'remainderTotal', v_remainder,
      'offsetReceivableAccountName', v_off_recv.name,
      'offsetReceivableBalance', v_off_recv.balance,
      'offsetReceivableBalanceAfter',
        case when v_off_recv.id is not null then v_off_recv.balance - v_offset end,
      'offsetPayableAccountName', v_off_pay.name,
      'offsetPayableOwed',
        case when v_off_pay.id is not null then abs(v_off_pay.balance) end,
      'offsetPayableOwedAfter',
        case when v_off_pay.id is not null then abs(v_off_pay.balance) - v_offset end,
      'remainderReceivableAccountName',
        case when v_remainder > 0
             then private.inter_shop_account_name(v_src, p_to_shop, 'otherCurrentAsset') end,
      'remainderPayableAccountName',
        case when v_remainder > 0
             then private.inter_shop_account_name(p_to_shop, v_src, 'currentLiability') end),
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
  v_off_recv public.finance_accounts%rowtype;
  v_off_pay public.finance_accounts%rowtype;
  v_offset numeric := 0;
  v_remainder numeric := 0;
  v_src_acct_name text;
  v_dst_acct_name text;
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
      'offsetTotal', coalesce(v_existing."offsetTotal", 0),
      'remainderTotal', coalesce(v_existing."remainderTotal",
                                 v_existing."postedTotal" - coalesce(v_existing."offsetTotal", 0)),
      'offsetReceivableAccountName', v_existing."offsetReceivableAccountName",
      'offsetPayableAccountName', v_existing."offsetPayableAccountName",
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

    -- Netting (Muse SQL 31): first offset the opposite inter-shop pair
    -- (receiver's receivable from sender + sender's payable to receiver).
    -- Only the remainder posts to the sender-claim pair, which is created
    -- only when a remainder exists. Opposite accounts are never created
    -- here; a missing/zero opposite balance means no offset.
    select * into v_off_recv from public.finance_accounts a
     where a."ownerShopId" = p_to_shop and a."counterpartyShopId" = v_src
       and a."accountClass" = 'otherCurrentAsset' and not a."isArchived"
     order by a."createdAt", a.id limit 1;
    select * into v_off_pay from public.finance_accounts a
     where a."ownerShopId" = v_src and a."counterpartyShopId" = p_to_shop
       and a."accountClass" = 'currentLiability' and not a."isArchived"
     order by a."createdAt", a.id limit 1;
    if v_off_recv.id is not null and v_off_pay.id is not null then
      perform 1 from public.finance_accounts
       where id in (v_off_recv.id, v_off_pay.id) order by id for update;
      select * into v_off_recv from public.finance_accounts where id = v_off_recv.id;
      select * into v_off_pay from public.finance_accounts where id = v_off_pay.id;
      v_offset := least(v_posted_total,
                        floor(greatest(coalesce(v_off_recv.balance, 0), 0)),
                        floor(greatest(coalesce(-v_off_pay.balance, 0), 0)));
    end if;
    v_remainder := v_posted_total - v_offset;

    if v_remainder > 0 then
      v_receivable := private.ensure_inter_shop_account(v_src, p_to_shop, 'otherCurrentAsset');
      v_payable := private.ensure_inter_shop_account(p_to_shop, v_src, 'currentLiability');
      perform 1 from public.finance_accounts
       where id in (v_receivable.id, v_payable.id) order by id for update;
      select * into v_receivable from public.finance_accounts where id = v_receivable.id;
      select * into v_payable from public.finance_accounts where id = v_payable.id;
    end if;
    v_src_acct_name := coalesce(v_receivable.name, v_off_pay.name);
    v_dst_acct_name := coalesce(v_payable.name, v_off_recv.name);

    insert into public.stock_transfers (
      id, "clientMutationId", "fromShop", "toShop", "fromShopName", "toShopName",
      "createdBy", "createdByName", note, status, "lineCount",
      "totalValue", "postedTotal", "roundingDifference",
      "receivableAccountId", "payableAccountId",
      "receivableAccountName", "payableAccountName",
      "receivableBalanceAfter", "payableBalanceAfter",
      "offsetTotal", "remainderTotal",
      "offsetReceivableAccountId", "offsetPayableAccountId",
      "offsetReceivableAccountName", "offsetPayableAccountName",
      "offsetReceivableBalanceAfter", "offsetPayableBalanceAfter")
    values (
      v_transfer, v_mid, v_src, p_to_shop, v_src_name, v_dst_name,
      auth.uid(), v_actor, left(v_note, 500), 'completed', cardinality(v_ids),
      v_total_value, v_posted_total, round(v_posted_total - v_total_value, 2),
      v_receivable.id, v_payable.id, v_receivable.name, v_payable.name,
      case when v_remainder > 0 then v_receivable.balance + v_remainder end,
      case when v_remainder > 0 then v_payable.balance - v_remainder end,
      v_offset, v_remainder,
      case when v_offset > 0 then v_off_recv.id end,
      case when v_offset > 0 then v_off_pay.id end,
      case when v_offset > 0 then v_off_recv.name end,
      case when v_offset > 0 then v_off_pay.name end,
      case when v_offset > 0 then v_off_recv.balance - v_offset end,
      case when v_offset > 0 then v_off_pay.balance + v_offset end);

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
         left(format('Transfer %s: %s sent at last purchase price Rs %s = Rs %s. Inter-shop account: %s.',
                     v_transfer, v_detail, trim_scale(v_last_price),
                     trim_scale(v_line_value), v_src_acct_name)
              || coalesce(' - ' || v_note, ''), 1000),
         v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_transfer),
        (gen_random_uuid()::text, p_to_shop, v_dst_id, v_d.name, 'transfer_in', 'transfer_in',
         v_n, v_dst_before, v_dst_before + v_moved, v_moved,
         case when v_liquid then v_moved end,
         case when v_liquid then v_dst_before + v_moved end,
         left('Transfer from ' || v_src_name, 200),
         left(format('Transfer %s: %s received at last purchase price Rs %s = Rs %s. Inter-shop account: %s.',
                     v_transfer, v_detail, trim_scale(v_last_price),
                     trim_scale(v_line_value), v_dst_acct_name)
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
    -- rounding difference are stored on stock_transfers. Netting legs
    -- reduce the opposite pair; remainder legs grow the sender-claim pair.
    if v_offset > 0 then
      insert into public.finance_transactions (
        id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
        type, direction, amount, "transferId", description, notes,
        "referenceId", "referenceType", "actorName", "actorRole",
        "createdBy", "occurredAt", "createdAt", "updatedAt")
      values
        (v_transfer || ':netting-receivable', p_to_shop, p_to_shop, v_off_recv.id, v_off_pay.id,
         'transferOut', 'out', v_offset, v_transfer || ':netting',
         left(format('Stock transfer from %s — %s reduced (netted against inter-shop balance)', v_src_name, v_off_recv.name), 500),
         left(format('Stock transfer %s: %s. Rs %s of Rs %s netted against existing inter-shop balance; no cash/sale/expense effect.',
                     v_transfer, coalesce(v_item_summary, ''), trim_scale(v_offset),
                     trim_scale(v_posted_total))
              || coalesce(' Note: ' || v_note, ''), 1000),
         v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
        (v_transfer || ':netting-payable', v_src, v_src, v_off_pay.id, v_off_recv.id,
         'transferIn', 'in', v_offset, v_transfer || ':netting',
         left(format('Stock transfer to %s — %s reduced (netted against inter-shop balance)', v_dst_name, v_off_pay.name), 500),
         left(format('Stock transfer %s: %s. Rs %s of Rs %s netted against existing inter-shop balance; no cash/sale/expense effect.',
                     v_transfer, coalesce(v_item_summary, ''), trim_scale(v_offset),
                     trim_scale(v_posted_total))
              || coalesce(' Note: ' || v_note, ''), 1000),
         v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());
    end if;

    if v_remainder > 0 then
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
      type, direction, amount, "transferId", description, notes,
      "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt")
    values
      (v_transfer || ':stock-receivable', v_src, v_src, v_receivable.id, v_payable.id,
       'transferIn', 'in', v_remainder, v_transfer,
       left(format('Stock transfer to %s — %s receivable', v_dst_name, v_receivable.name), 500),
       left(format('Stock transfer %s: %s. Exact value Rs %s at last purchase price; posted Rs %s.',
                   v_transfer, coalesce(v_item_summary, ''), trim_scale(v_total_value),
                   trim_scale(v_posted_total))
            || coalesce(' Note: ' || v_note, ''), 1000),
       v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
      (v_transfer || ':stock-payable', p_to_shop, p_to_shop, v_payable.id, v_receivable.id,
       'transferOut', 'out', v_remainder, v_transfer,
       left(format('Stock transfer from %s — %s payable', v_src_name, v_payable.name), 500),
       left(format('Stock transfer %s: %s. Exact value Rs %s at last purchase price; posted Rs %s owed.',
                   v_transfer, coalesce(v_item_summary, ''), trim_scale(v_total_value),
                   trim_scale(v_posted_total))
            || coalesce(' Note: ' || v_note, ''), 1000),
       v_transfer, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());
    end if;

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
      'offsetTotal', v_offset,
      'remainderTotal', v_remainder,
      'offsetReceivableAccountName', case when v_offset > 0 then v_off_recv.name end,
      'offsetPayableAccountName', case when v_offset > 0 then v_off_pay.name end,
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
  v_off_recv public.finance_accounts%rowtype;
  v_off_pay public.finance_accounts%rowtype;
  v_offset numeric := 0;
  v_remainder numeric := 0;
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
  if v_t."totalValue" is null or v_t."postedTotal" is null then
    raise exception 'This is an old stock-only transfer with no receivable/payable value, so it cannot be reversed automatically.'
      using errcode = '22023';
  end if;
  -- Effective legs (Muse SQL 31): offset legs + remainder legs always sum
  -- to postedTotal, including after a netting repair converted remainder
  -- into offset. Legacy gross rows have offset 0, remainder = postedTotal.
  v_offset := coalesce(v_t."offsetTotal", 0);
  v_remainder := coalesce(v_t."remainderTotal", v_t."postedTotal" - v_offset);
  if v_remainder > 0
     and (v_t."receivableAccountId" is null or v_t."payableAccountId" is null) then
    raise exception 'This transfer has a remainder with no receivable/payable account, so it cannot be reversed automatically.'
      using errcode = '22023';
  end if;
  if v_offset > 0
     and (v_t."offsetReceivableAccountId" is null or v_t."offsetPayableAccountId" is null) then
    raise exception 'This transfer has netted legs with no offset account recorded, so it cannot be reversed automatically.'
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
   where id = any(array_remove(array[v_t."receivableAccountId", v_t."payableAccountId",
                                     v_t."offsetReceivableAccountId",
                                     v_t."offsetPayableAccountId"], null))
   order by id for update;
  if v_t."receivableAccountId" is not null then
    select * into v_receivable from public.finance_accounts where id = v_t."receivableAccountId";
  end if;
  if v_t."payableAccountId" is not null then
    select * into v_payable from public.finance_accounts where id = v_t."payableAccountId";
  end if;
  if v_t."offsetReceivableAccountId" is not null then
    select * into v_off_recv from public.finance_accounts where id = v_t."offsetReceivableAccountId";
  end if;
  if v_t."offsetPayableAccountId" is not null then
    select * into v_off_pay from public.finance_accounts where id = v_t."offsetPayableAccountId";
  end if;
  if (v_remainder > 0 and (v_receivable.id is null or v_payable.id is null
        or v_receivable."isArchived" or v_payable."isArchived"))
     or (v_offset > 0 and (v_off_recv.id is null or v_off_pay.id is null
        or v_off_recv."isArchived" or v_off_pay."isArchived")) then
    raise exception 'Receivable/payable account is missing or archived; reversal blocked.'
      using errcode = '22023';
  end if;
  if v_remainder > 0 and v_receivable.balance < v_remainder then
    raise exception 'Cannot reverse: % balance is Rs %, less than this transfer remainder Rs %. It may already be settled.',
      v_receivable.name, trim_scale(v_receivable.balance), trim_scale(v_remainder)
      using errcode = '22023';
  end if;
  if v_remainder > 0 and v_payable.balance > -v_remainder then
    raise exception 'Cannot reverse: % owed is Rs %, less than this transfer remainder Rs %. It may already be settled.',
      v_payable.name, trim_scale(abs(v_payable.balance)), trim_scale(v_remainder)
      using errcode = '22023';
  end if;
  -- Balance immediately after this transfer posted: a later settlement
  -- (even against an older balance) drops below it and blocks reversal.
  if v_remainder > 0 and v_t."nettingRepairedAt" is null
     and v_t."receivableBalanceAfter" is not null
     and v_receivable.balance < v_t."receivableBalanceAfter" then
    raise exception 'Cannot reverse: % balance is Rs %, below Rs % after this transfer. It may already be settled or changed.',
      v_receivable.name, trim_scale(v_receivable.balance),
      trim_scale(v_t."receivableBalanceAfter") using errcode = '22023';
  end if;
  if v_remainder > 0 and v_t."nettingRepairedAt" is null
     and v_t."payableBalanceAfter" is not null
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
       left(format('Transfer %s reversed: stock returned. Inter-shop account %s adjusted by Rs %s.',
                   v_t.id, coalesce(v_receivable.name, v_off_pay.name), trim_scale(v_t."postedTotal"))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_t.id),
      (gen_random_uuid()::text, v_t."toShop", v_item."toProductId", v_item."toProductName",
       'transfer_reversal_out', 'transfer_reversal_out', -v_item.quantity,
       (v_plan -> v_item."fromProductId" ->> 'dstBefore')::numeric,
       v_before_qty, -v_item."stockMoved",
       case when v_liquid then -v_item."stockMoved" end,
       case when v_liquid then v_before_qty end,
       left('Transfer reversal to ' || coalesce(v_t."fromShopName", 'linked shop'), 200),
       left(format('Transfer %s reversed: stock returned. Inter-shop account %s adjusted by Rs %s.',
                   v_t.id, coalesce(v_payable.name, v_off_recv.name), trim_scale(v_t."postedTotal"))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_actor, v_actor, 'admin', v_now_iso, now(), auth.uid()::text, v_t.id);
  end loop;

  if v_offset > 0 then
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
      type, direction, amount, "transferId", description, notes,
      "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt")
    values
      (v_t.id || ':reversal-netting-receivable', v_t."toShop", v_t."toShop",
       v_off_recv.id, v_off_pay.id, 'transferIn', 'in', v_offset,
       v_t.id || ':reversal-netting',
       left(format('Stock transfer reversal — %s netting reversed', v_off_recv.name), 500),
       left(format('Reversal of stock transfer %s netted legs Rs %s.', v_t.id, trim_scale(v_offset))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
      (v_t.id || ':reversal-netting-payable', v_t."fromShop", v_t."fromShop",
       v_off_pay.id, v_off_recv.id, 'transferOut', 'out', v_offset,
       v_t.id || ':reversal-netting',
       left(format('Stock transfer reversal — %s netting reversed', v_off_pay.name), 500),
       left(format('Reversal of stock transfer %s netted legs Rs %s.', v_t.id, trim_scale(v_offset))
            || coalesce(' Reason: ' || v_reason, ''), 1000),
       v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());
  end if;

  if v_remainder > 0 then
  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", description, notes,
    "referenceId", "referenceType", "actorName", "actorRole",
    "createdBy", "occurredAt", "createdAt", "updatedAt")
  values
    (v_t.id || ':reversal-receivable', v_t."fromShop", v_t."fromShop",
     v_receivable.id, v_payable.id, 'transferOut', 'out', v_remainder,
     v_t.id || ':reversal',
     left(format('Stock transfer reversal — %s receivable reversed', v_receivable.name), 500),
     left(format('Reversal of stock transfer %s. Exact value Rs %s; posted Rs %s.',
                 v_t.id, trim_scale(v_t."totalValue"), trim_scale(v_t."postedTotal"))
          || coalesce(' Reason: ' || v_reason, ''), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
    (v_t.id || ':reversal-payable', v_t."toShop", v_t."toShop",
     v_payable.id, v_receivable.id, 'transferIn', 'in', v_remainder,
     v_t.id || ':reversal',
     left(format('Stock transfer reversal — %s payable reversed', v_payable.name), 500),
     left(format('Reversal of stock transfer %s. Exact value Rs %s; posted Rs %s owed reversed.',
                 v_t.id, trim_scale(v_t."totalValue"), trim_scale(v_t."postedTotal"))
          || coalesce(' Reason: ' || v_reason, ''), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());
  end if;

  return jsonb_build_object(
    'status', 'reversed', 'transferStatus', 'reversed', 'transferId', v_t.id,
    'totalValue', v_t."totalValue", 'postedTotal', v_t."postedTotal",
    'receivableAccountName', v_receivable.name,
    'payableAccountName', v_payable.name,
    'offsetTotal', v_offset,
    'remainderTotal', v_remainder,
    'offsetReceivableAccountName', v_off_recv.name,
    'offsetPayableAccountName', v_off_pay.name,
    'lines', private.transfer_lines(v_t.id));
end;
$$;

revoke all on function public.reverse_stock_transfer(text, text) from public, anon;
grant execute on function public.reverse_stock_transfer(text, text) to authenticated;


-- ---------------------------------------------------------------------
-- Repair: net an already-posted gross transfer against the opposite pair
-- ---------------------------------------------------------------------
create or replace function public.repair_stock_transfer_netting(
  p_transfer_id text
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
  v_gross_recv public.finance_accounts%rowtype;
  v_gross_pay public.finance_accounts%rowtype;
  v_off_recv public.finance_accounts%rowtype;
  v_off_pay public.finance_accounts%rowtype;
  v_remainder numeric;
  v_amt numeric := 0;
  v_round integer;
begin
  if v_caller is null then
    raise exception 'Only a shop admin can repair transfer netting.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_transfer_id), '') = '' then
    raise exception 'Transfer id is required.' using errcode = '22023';
  end if;

  select * into v_t from public.stock_transfers where id = p_transfer_id;
  if not found then
    raise exception 'Stock transfer not found.' using errcode = '22023';
  end if;
  if v_caller not in (v_t."fromShop", v_t."toShop") then
    raise exception 'Only an admin of one of the two shops can repair this transfer.'
      using errcode = '42501';
  end if;

  perform private.transfer_lock_shops(v_t."fromShop", v_t."toShop");
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;

  if v_t.status <> 'completed' or v_t."postedTotal" is null then
    raise exception 'Only a completed valued transfer can be netted.' using errcode = '22023';
  end if;
  v_remainder := coalesce(v_t."remainderTotal",
                          v_t."postedTotal" - coalesce(v_t."offsetTotal", 0));
  if v_remainder <= 0 then
    return jsonb_build_object(
      'status', 'duplicate', 'transferId', v_t.id,
      'nettedTotal', coalesce(v_t."offsetTotal", 0), 'remainderTotal', 0,
      'message', 'This transfer is already fully netted.');
  end if;
  if v_t."receivableAccountId" is null or v_t."payableAccountId" is null then
    raise exception 'This transfer has no gross receivable/payable pair to net.'
      using errcode = '22023';
  end if;

  select * into v_off_recv from public.finance_accounts a
   where a."ownerShopId" = v_t."toShop" and a."counterpartyShopId" = v_t."fromShop"
     and a."accountClass" = 'otherCurrentAsset' and not a."isArchived"
   order by a."createdAt", a.id limit 1;
  select * into v_off_pay from public.finance_accounts a
   where a."ownerShopId" = v_t."fromShop" and a."counterpartyShopId" = v_t."toShop"
     and a."accountClass" = 'currentLiability' and not a."isArchived"
   order by a."createdAt", a.id limit 1;
  if v_off_recv.id is null or v_off_pay.id is null then
    return jsonb_build_object(
      'status', 'nothing_to_net', 'transferId', v_t.id,
      'nettedTotal', coalesce(v_t."offsetTotal", 0), 'remainderTotal', v_remainder,
      'message', 'No opposite inter-shop balance exists to net against.');
  end if;

  perform 1 from public.finance_accounts
   where id in (v_t."receivableAccountId", v_t."payableAccountId",
                v_off_recv.id, v_off_pay.id)
   order by id for update;
  select * into v_gross_recv from public.finance_accounts where id = v_t."receivableAccountId";
  select * into v_gross_pay from public.finance_accounts where id = v_t."payableAccountId";
  select * into v_off_recv from public.finance_accounts where id = v_off_recv.id;
  select * into v_off_pay from public.finance_accounts where id = v_off_pay.id;
  if v_gross_recv.id is null or v_gross_pay.id is null
     or v_gross_recv."isArchived" or v_gross_pay."isArchived"
     or v_off_recv."isArchived" or v_off_pay."isArchived" then
    raise exception 'An inter-shop account is missing or archived; netting repair blocked.'
      using errcode = '22023';
  end if;

  v_amt := least(v_remainder,
                 floor(greatest(coalesce(v_gross_recv.balance, 0), 0)),
                 floor(greatest(coalesce(-v_gross_pay.balance, 0), 0)),
                 floor(greatest(coalesce(v_off_recv.balance, 0), 0)),
                 floor(greatest(coalesce(-v_off_pay.balance, 0), 0)));
  if v_amt <= 0 then
    return jsonb_build_object(
      'status', case when v_t."nettingRepairedAt" is not null then 'duplicate' else 'nothing_to_net' end,
      'transferId', v_t.id,
      'nettedTotal', coalesce(v_t."offsetTotal", 0), 'remainderTotal', v_remainder,
      'message', 'No balance available to net against right now.');
  end if;

  select coalesce(nullif(btrim(p.username), ''), 'Admin') into v_actor
    from public.profiles p where p.id = auth.uid();
  v_round := coalesce(v_t."nettingRepairCount", 0) + 1;

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", description, notes,
    "referenceId", "referenceType", "actorName", "actorRole",
    "createdBy", "occurredAt", "createdAt", "updatedAt")
  values
    (v_t.id || ':netting-repair-' || v_round || ':gross-receivable',
     v_t."fromShop", v_t."fromShop", v_gross_recv.id, v_gross_pay.id,
     'transferOut', 'out', v_amt, v_t.id || ':netting-repair-' || v_round || ':gross',
     left(format('Transfer netting repair — %s reduced', v_gross_recv.name), 500),
     left(format('Netting repair of stock transfer %s: Rs %s gross legs offset against existing inter-shop balance. No stock/cash/sale/expense effect.',
                 v_t.id, trim_scale(v_amt)), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
    (v_t.id || ':netting-repair-' || v_round || ':gross-payable',
     v_t."toShop", v_t."toShop", v_gross_pay.id, v_gross_recv.id,
     'transferIn', 'in', v_amt, v_t.id || ':netting-repair-' || v_round || ':gross',
     left(format('Transfer netting repair — %s reduced', v_gross_pay.name), 500),
     left(format('Netting repair of stock transfer %s: Rs %s gross legs offset against existing inter-shop balance. No stock/cash/sale/expense effect.',
                 v_t.id, trim_scale(v_amt)), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
    (v_t.id || ':netting-repair-' || v_round || ':offset-receivable',
     v_t."toShop", v_t."toShop", v_off_recv.id, v_off_pay.id,
     'transferOut', 'out', v_amt, v_t.id || ':netting-repair-' || v_round || ':offset',
     left(format('Transfer netting repair — %s reduced (netted)', v_off_recv.name), 500),
     left(format('Netting repair of stock transfer %s: Rs %s netted against existing inter-shop balance. No stock/cash/sale/expense effect.',
                 v_t.id, trim_scale(v_amt)), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now()),
    (v_t.id || ':netting-repair-' || v_round || ':offset-payable',
     v_t."fromShop", v_t."fromShop", v_off_pay.id, v_off_recv.id,
     'transferIn', 'in', v_amt, v_t.id || ':netting-repair-' || v_round || ':offset',
     left(format('Transfer netting repair — %s reduced (netted)', v_off_pay.name), 500),
     left(format('Netting repair of stock transfer %s: Rs %s netted against existing inter-shop balance. No stock/cash/sale/expense effect.',
                 v_t.id, trim_scale(v_amt)), 1000),
     v_t.id, 'transfer', v_actor, 'admin', auth.uid()::text, now(), now(), now());

  update public.stock_transfers
     set "offsetTotal" = coalesce("offsetTotal", 0) + v_amt,
         "remainderTotal" = v_remainder - v_amt,
         "offsetReceivableAccountId" = v_off_recv.id,
         "offsetPayableAccountId" = v_off_pay.id,
         "offsetReceivableAccountName" = v_off_recv.name,
         "offsetPayableAccountName" = v_off_pay.name,
         "offsetReceivableBalanceAfter" = v_off_recv.balance - v_amt,
         "offsetPayableBalanceAfter" = v_off_pay.balance + v_amt,
         "nettingRepairedAt" = now(),
         "nettingRepairedBy" = auth.uid(),
         "nettingRepairTotal" = coalesce("nettingRepairTotal", 0) + v_amt,
         "nettingRepairCount" = v_round
   where id = v_t.id;

  return jsonb_build_object(
    'status', 'netted', 'transferId', v_t.id,
    'nettedNow', v_amt,
    'nettedTotal', coalesce(v_t."offsetTotal", 0) + v_amt,
    'remainderTotal', v_remainder - v_amt,
    'grossReceivableAccountName', v_gross_recv.name,
    'grossReceivableBalanceAfter', v_gross_recv.balance - v_amt,
    'grossPayableAccountName', v_gross_pay.name,
    'grossPayableOwedAfter', abs(v_gross_pay.balance) - v_amt,
    'offsetReceivableAccountName', v_off_recv.name,
    'offsetReceivableBalanceAfter', v_off_recv.balance - v_amt,
    'offsetPayableAccountName', v_off_pay.name,
    'offsetPayableOwedAfter', abs(v_off_pay.balance) - v_amt);
end;
$$;

revoke all on function public.repair_stock_transfer_netting(text) from public, anon;
grant execute on function public.repair_stock_transfer_netting(text) to authenticated;

notify pgrst, 'reload schema';

commit;
