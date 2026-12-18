-- Created by Muse (Sheru) — Muse SQL 30: Flavour purchase bottle-size / direct-ml entry
-- Status: Not run yet.
-- =====================================================================
-- Run AFTER Muse SQL 28 (contra settlement) and Muse SQL 29
-- (inventory-only posting). Safe to run more than once.
--
-- Problem: an e-liquid product has ONE default bottle size
-- (products."bottleSize", e.g. 30ml) and stockQuantity is total ml.
-- Inventory bill/expense items {productId, units, unitPrice} always
-- meant units = whole sealed bottles of the DEFAULT size, so buying
-- 15ml or 20ml bottles of a 30ml-setup flavour added the wrong ml
-- and the wrong cost per ml.
--
-- Item JSON contract (bill + paid/via-liability inventory expense,
-- create and edit; SQL 29 wrappers pass p_items through unchanged
-- and still force category 'Inventory Purchase'):
--   {productId, units, unitPrice}                    -- unchanged
--   {productId, units, unitPrice, bottleSizeMl}      -- e-liquid only:
--        units = whole sealed bottles, unitPrice = price per bottle,
--        bottleSizeMl = ml in EACH bottle of THIS purchase (>0, <=1000)
--   {productId, units, unitPrice, entryMode:'ml'}    -- e-liquid only:
--        units = total ml bought, unitPrice = price PER ML
--        (UI sends total/ml; line total stays units*unitPrice)
--   entryMode:'bottles' is the default. bottleSizeMl or entryMode
--   'ml' on a coil/device/accessory is rejected with a clear error,
--   as is bottleSizeMl together with entryMode 'ml'.
--
-- Stock/cost: stock added = bottles*bottleSizeMl (or ml direct);
-- cost per ml = unitPrice/bottleSizeMl (or unitPrice in ml mode);
-- weighted-average unitCostPerMl as before; costPrice stays
-- cost-per-ml * DEFAULT bottle size. Bottles mode creates N closed
-- bottle rows of bottleSizeMl; ml mode creates one opened bottle
-- row (bottleSize = remainingMl = total ml).
--
-- Each stored line now also keeps "bottleSizeMl", "entryMode" and
-- "stockQuantityAdded" (ml for e-liquid, units otherwise) so edit /
-- delete reversal removes the EXACT ml that was added even if the
-- product default size changed later. Bottles-mode reversal removes
-- closed full bottles of the stored size (blocked, naming the
-- product, if one was opened/sold); ml-mode reversal removes the
-- untouched opened bottle of exactly that ml (blocked if used).
-- Legacy lines are backfilled from the product default size where
-- derivable; underivable lines stay null and keep the old
-- derivation on reversal.
--
-- lastPurchasePrice stays PER DEFAULT BOTTLE: the recompute now
-- normalises a line's unitPrice (15ml bottle Rs 900 on a 30ml
-- product -> Rs 1800; ml mode Rs 55/ml -> Rs 1650), so inter-shop
-- transfer pricing is unchanged in meaning.
--
-- Implementation: private.apply_inventory_items /
-- private.reverse_inventory_items carry the shared logic (edit
-- paths already used them); the three create paths that duplicated
-- the stock block inline (create_bill, record_paid_inventory_expense,
-- record_inventory_expense_via_liability base signatures) now call
-- apply_inventory_items with the same log reason/notes, so there is
-- one stock implementation. SQL 29 category-forcing wrappers (the
-- longer signatures) are NOT touched. No sale, cash, account or
-- category behaviour changes.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.bill_items') is null
     or to_regclass('public.expense_items') is null
     or to_regclass('public.bottles') is null then
    raise exception 'apply the Bills migrations 20261212010000 to 20261212050000 first';
  end if;
  if to_regprocedure('private.apply_inventory_items(uuid,jsonb,text,text)') is null
     or to_regprocedure('private.recompute_product_last_purchase_price(uuid,text)') is null then
    raise exception 'apply Muse SQL 5 (bills edit) and the stock-transfer migration first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Per-line purchase size / ml actually added.
-- ---------------------------------------------------------------------
alter table public.bill_items
  add column if not exists "bottleSizeMl" numeric,
  add column if not exists "stockQuantityAdded" numeric,
  add column if not exists "entryMode" text;
alter table public.expense_items
  add column if not exists "bottleSizeMl" numeric,
  add column if not exists "stockQuantityAdded" numeric,
  add column if not exists "entryMode" text;

do $$
declare t text;
begin
  foreach t in array array['bill_items', 'expense_items'] loop
    if not exists (select 1 from pg_catalog.pg_constraint
                    where conname = t || '_bottle_size_ml_check'
                      and conrelid = ('public.' || t)::regclass) then
      execute format(
        'alter table public.%I add constraint %I check '
        || '("bottleSizeMl" is null or ("bottleSizeMl" > 0 and "bottleSizeMl" <= 1000))',
        t, t || '_bottle_size_ml_check');
    end if;
    if not exists (select 1 from pg_catalog.pg_constraint
                    where conname = t || '_stock_added_check'
                      and conrelid = ('public.' || t)::regclass) then
      execute format(
        'alter table public.%I add constraint %I check '
        || '("stockQuantityAdded" is null or "stockQuantityAdded" > 0)',
        t, t || '_stock_added_check');
    end if;
    if not exists (select 1 from pg_catalog.pg_constraint
                    where conname = t || '_entry_mode_check'
                      and conrelid = ('public.' || t)::regclass) then
      execute format(
        'alter table public.%I add constraint %I check '
        || '("entryMode" is null or "entryMode" in (''bottles'', ''ml''))',
        t, t || '_entry_mode_check');
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 2. lastPurchasePrice normalisation (per DEFAULT bottle). Same
--    latest-wins logic as 20261212100000; only the price taken from
--    an inventory line changes for non-default-size / ml lines.
--    Defined before the backfill so its trigger recomputes agree.
-- ---------------------------------------------------------------------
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
      select case
               when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                    and d.default_ml > 0 and bi."entryMode" = 'ml'
                 then bi."unitPrice" * d.default_ml
               when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                    and d.default_ml > 0 and bi."bottleSizeMl" > 0
                 then bi."unitPrice" / bi."bottleSizeMl" * d.default_ml
               else bi."unitPrice"
             end as price,
             b."billDate" as at,
             'inventory_bill'::text as source,
             b.id as source_id,
             0 as manual_priority,
             greatest(b."createdAt", bi."createdAt") as created_at
        from public.bill_items bi
        join public.bills b on b.id = bi."billId"
        left join public.products pr
          on pr.id = bi."productId" and pr."shopId" = bi."shopId"
        cross join lateral (
          select case when regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')
                           ~ '^[0-9]+(\.[0-9]+)?$'
                      then regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
                 end as default_ml
        ) d
       where bi."shopId" = p_shop
         and bi."productId" = p_product_id
         and b."shopId" = p_shop
         and b.kind = 'inventory'
         and b.status <> 'void'
         and bi."unitPrice" > 0
      union all
      select case
               when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                    and d.default_ml > 0 and ei."entryMode" = 'ml'
                 then ei."unitPrice" * d.default_ml
               when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                    and d.default_ml > 0 and ei."bottleSizeMl" > 0
                 then ei."unitPrice" / ei."bottleSizeMl" * d.default_ml
               else ei."unitPrice"
             end,
             coalesce(e."expenseDate", e."createdAt"),
             'inventory_expense'::text,
             e.id,
             0,
             greatest(coalesce(e."createdAt", ei."createdAt"), ei."createdAt")
        from public.expense_items ei
        join public.expenses e on e.id = ei."expenseId"
        left join public.products pr
          on pr.id = ei."productId" and pr."shopId" = ei."shopId"
        cross join lateral (
          select case when regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')
                           ~ '^[0-9]+(\.[0-9]+)?$'
                      then regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
                 end as default_ml
        ) d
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

-- ---------------------------------------------------------------------
-- 3. Backfill legacy lines (metadata only; no stock/money change).
--    E-liquid: bottleSizeMl = product default size, stock added =
--    units * size. Other products: stock added = units. E-liquid
--    with no parseable default size stays null (old derivation).
--    Only null rows are touched, so a re-run changes nothing.
-- ---------------------------------------------------------------------
update public.bill_items bi
   set "entryMode" = 'bottles',
       "bottleSizeMl" = case when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                             then case when d.default_ml > 0 then d.default_ml end end,
       "stockQuantityAdded" = case
         when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
           then case when d.default_ml > 0 then bi.units * d.default_ml end
         else bi.units end
  from public.products pr
  cross join lateral (
    select case when regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')
                     ~ '^[0-9]+(\.[0-9]+)?$'
                then regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
           end as default_ml
  ) d
 where pr.id = bi."productId" and pr."shopId" = bi."shopId"
   and bi."stockQuantityAdded" is null and bi."entryMode" is null;

update public.expense_items ei
   set "entryMode" = 'bottles',
       "bottleSizeMl" = case when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
                             then case when d.default_ml > 0 then d.default_ml end end,
       "stockQuantityAdded" = case
         when lower(btrim(coalesce(pr.category, ''))) = 'e-liquid'
           then case when d.default_ml > 0 then ei.units * d.default_ml end
         else ei.units end
  from public.products pr
  cross join lateral (
    select case when regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')
                     ~ '^[0-9]+(\.[0-9]+)?$'
                then regexp_replace(coalesce(pr."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
           end as default_ml
  ) d
 where pr.id = ei."productId" and pr."shopId" = ei."shopId"
   and ei."stockQuantityAdded" is null and ei."entryMode" is null;

-- Lines whose product row is gone: units were plain units or
-- default bottles; only the mode is knowable.
update public.bill_items set "entryMode" = 'bottles'
 where "entryMode" is null and "stockQuantityAdded" is null
   and not exists (select 1 from public.products pr
                    where pr.id = bill_items."productId"
                      and pr."shopId" = bill_items."shopId");
update public.expense_items set "entryMode" = 'bottles'
 where "entryMode" is null and "stockQuantityAdded" is null
   and not exists (select 1 from public.products pr
                    where pr.id = expense_items."productId"
                      and pr."shopId" = expense_items."shopId");

-- ---------------------------------------------------------------------
-- 4. Shared stock apply. Same weighted-average / bottle / log
--    behaviour as Muse SQL 5, plus per-purchase bottleSizeMl and
--    entryMode 'ml' for e-liquid (see header contract).
--    p_items: [{"productId","units","unitPrice",
--               "bottleSizeMl"?,"entryMode"?}, ...]
--    Returns {"total": n, "lines":[{productId,productName,units,
--    unitPrice,lineTotal,entryMode,bottleSizeMl,stockQuantityAdded}]}
--    so the caller can store item rows.
-- ---------------------------------------------------------------------
create or replace function private.apply_inventory_items(
  p_shop_id uuid, p_items jsonb, p_reason text, p_notes_prefix text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_unit_price numeric; v_line numeric;
  v_liquid boolean; v_default_ml numeric; v_bottle_ml numeric;
  v_mode text; v_stock_add numeric; v_cost_per_ml numeric;
  v_before numeric; v_old_cost numeric; v_new_cost numeric;
  v_total numeric := 0; v_lines jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'An inventory purchase needs at least one item.' using errcode = '22023';
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  perform 1 from public.products pr
   where pr."shopId" = p_shop_id
     and pr.id in (select distinct i->>'productId' from jsonb_array_elements(p_items) i)
   order by pr.id for update;

  -- Validate + total before any stock moves.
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
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_mode := coalesce(nullif(btrim(lower(coalesce(v_item->>'entryMode', ''))), ''), 'bottles');
    if v_mode not in ('bottles', 'ml') then
      raise exception 'Entry mode for "%" must be bottles or ml.', v_product.name
        using errcode = '22023';
    end if;
    if v_item ? 'bottleSizeMl' and jsonb_typeof(v_item->'bottleSizeMl') <> 'null'
       and jsonb_typeof(v_item->'bottleSizeMl') <> 'number' then
      raise exception 'Bottle size (ml) for "%" must be a number.', v_product.name
        using errcode = '22023';
    end if;
    v_bottle_ml := (v_item->>'bottleSizeMl')::numeric;
    if not v_liquid then
      if v_mode = 'ml' or v_bottle_ml is not null then
        raise exception '"%" is not an e-liquid flavour, so bottle size / ml entry does not apply. Enter plain units for it.',
          v_product.name using errcode = '22023';
      end if;
    else
      v_default_ml := case
        when regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')
             ~ '^[0-9]+(\.[0-9]+)?$'
        then regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
      end;
      if v_default_ml is null or v_default_ml <= 0 then
        raise exception 'E-liquid product "%" has no bottle size. Fix it in Products first.',
          v_product.name using errcode = '22023';
      end if;
      if v_mode = 'ml' then
        if v_bottle_ml is not null then
          raise exception 'For "%" either enter total ml (entryMode ml) or bottles with a bottle size, not both.',
            v_product.name using errcode = '22023';
        end if;
        if v_units > 100000 then
          raise exception 'Ml quantity for "%" looks too large. Check the entry.',
            v_product.name using errcode = '22023';
        end if;
      else
        if v_units <> trunc(v_units) then
          raise exception 'E-liquid units are whole sealed bottles. Use ml entry for a part quantity of "%".',
            v_product.name using errcode = '22023';
        end if;
        v_bottle_ml := coalesce(v_bottle_ml, v_default_ml);
        if v_bottle_ml <= 0 or v_bottle_ml > 1000 then
          raise exception 'Bottle size for "%" must be above 0 and at most 1000 ml.',
            v_product.name using errcode = '22023';
        end if;
      end if;
    end if;
    v_total := v_total + round(v_units * v_unit_price, 2);
  end loop;
  if v_total <= 0 or v_total <> trunc(v_total) or v_total >= 1000000000000 then
    raise exception 'Inventory total must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_units := (v_item->>'units')::numeric;
    v_unit_price := (v_item->>'unitPrice')::numeric;
    v_line := round(v_units * v_unit_price, 2);
    select * into v_product from public.products
     where id = v_item->>'productId' and "shopId" = p_shop_id;
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_mode := coalesce(nullif(btrim(lower(coalesce(v_item->>'entryMode', ''))), ''), 'bottles');
    v_default_ml := case when v_liquid then
      case when regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')
                ~ '^[0-9]+(\.[0-9]+)?$'
           then regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
      end end;
    v_bottle_ml := case when v_liquid and v_mode = 'bottles'
                        then coalesce((v_item->>'bottleSizeMl')::numeric, v_default_ml) end;
    v_stock_add := case when not v_liquid then v_units
                        when v_mode = 'ml' then v_units
                        else v_units * v_bottle_ml end;
    v_before := greatest(coalesce(v_product."stockQuantity", 0), 0);
    if v_liquid then
      v_cost_per_ml := case when v_mode = 'ml' then v_unit_price
                            else v_unit_price / v_bottle_ml end;
      v_old_cost := case when coalesce(v_product."unitCostPerMl", 0) > 0
                         then v_product."unitCostPerMl"
                         else greatest(coalesce(v_product."costPrice", 0), 0) / v_default_ml end;
      v_new_cost := (v_before * (case when v_old_cost > 0 then v_old_cost
                                      else v_cost_per_ml end)
                     + v_stock_add * v_cost_per_ml)
                    / (v_before + v_stock_add);
      update public.products
         set "stockQuantity" = v_before + v_stock_add,
             "unitCostPerMl" = round(v_new_cost, 4),
             "costPrice" = round(v_new_cost * v_default_ml, 2),
             "updatedAt" = now()
       where id = v_product.id and "shopId" = p_shop_id;
      if v_mode = 'ml' then
        insert into public.bottles
          (id, "productId", "shopId", "bottleSize", "remainingMl", status, "createdAt", "updatedAt")
        values (gen_random_uuid()::text, v_product.id, p_shop_id,
                v_units, v_units, 'opened', now(), now());
      else
        insert into public.bottles
          (id, "productId", "shopId", "bottleSize", "remainingMl", status, "createdAt", "updatedAt")
        select gen_random_uuid()::text, v_product.id, p_shop_id, v_bottle_ml, v_bottle_ml,
               'closed', now(), now()
          from generate_series(1, v_units::integer);
      end if;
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

    v_lines := v_lines || jsonb_build_object(
      'productId', v_product.id, 'productName', v_product.name,
      'units', v_units, 'unitPrice', v_unit_price, 'lineTotal', v_line,
      'entryMode', v_mode, 'bottleSizeMl', v_bottle_ml,
      'stockQuantityAdded', v_stock_add);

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
      left(p_reason, 200),
      left(p_notes_prefix || ': ' || v_units
           || case when v_liquid and v_mode = 'ml'
                   then ' ml x Rs ' || v_unit_price || '/ml'
                   when v_liquid and v_bottle_ml <> v_default_ml
                   then ' bottle(s) of ' || trim(to_char(v_bottle_ml, 'FM999999990.###'))
                        || 'ml x Rs ' || v_unit_price
                   else ' unit(s) x Rs ' || v_unit_price end, 1000),
      coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), v_uid::text);
  end loop;

  return jsonb_build_object('total', v_total, 'lines', v_lines);
end $$;

-- ---------------------------------------------------------------------
-- 5. Shared stock reversal. Uses the stored stockQuantityAdded /
--    bottleSizeMl / entryMode when present (exact ml even if the
--    product default size changed since); legacy lines without them
--    keep the old units * current-default-size derivation.
--    p_items: [{"productId","productName","units","lineTotal",
--               "entryMode"?,"bottleSizeMl"?,"stockQuantityAdded"?}]
-- ---------------------------------------------------------------------
create or replace function private.reverse_inventory_items(
  p_shop_id uuid, p_items jsonb, p_reason text, p_notes_prefix text,
  p_action text default 'delete'
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_line_total numeric;
  v_liquid boolean; v_default_ml numeric; v_bottle_ml numeric;
  v_mode text; v_stock_remove numeric; v_bottle_id text;
  v_before numeric; v_after numeric;
  v_cur_cost numeric; v_new_cost numeric; v_closed_count integer;
  v_verb text := coalesce(nullif(btrim(coalesce(p_action, '')), ''), 'delete');
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    return;
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  perform 1 from public.products pr
   where pr."shopId" = p_shop_id
     and pr.id in (select distinct i->>'productId' from jsonb_array_elements(p_items) i)
   order by pr.id for update;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_units := (v_item->>'units')::numeric;
    v_line_total := coalesce((v_item->>'lineTotal')::numeric, 0);
    v_mode := coalesce(nullif(btrim(lower(coalesce(v_item->>'entryMode', ''))), ''), 'bottles');
    select * into v_product from public.products
     where id = v_item->>'productId' and "shopId" = p_shop_id;
    if not found then
      raise exception 'Cannot %: product "%" is no longer in this shop, so its stock cannot be reversed.',
        v_verb, coalesce(nullif(v_item->>'productName', ''), 'unknown') using errcode = '22023';
    end if;
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_default_ml := case when v_liquid then
      case when regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')
                ~ '^[0-9]+(\.[0-9]+)?$'
           then regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g')::numeric
      end end;
    if v_liquid and (v_default_ml is null or v_default_ml <= 0) then
      raise exception 'Cannot %: e-liquid product "%" has no bottle size. Fix it in Products first.',
        v_verb, v_product.name using errcode = '22023';
    end if;
    v_bottle_ml := case when v_liquid and v_mode = 'bottles'
                        then coalesce((v_item->>'bottleSizeMl')::numeric, v_default_ml) end;
    v_stock_remove := coalesce(
      (v_item->>'stockQuantityAdded')::numeric,
      case when not v_liquid then v_units
           when v_mode = 'ml' then v_units
           else v_units * v_bottle_ml end);
    v_before := coalesce(v_product."stockQuantity", 0);
    if v_before < v_stock_remove then
      raise exception 'Cannot %: only % of "%" is left in stock, but this purchase added %. The stock has already been sold or used.',
        v_verb, trim(to_char(v_before, 'FM999999990.###')), v_product.name,
        trim(to_char(v_stock_remove, 'FM999999990.###')) using errcode = '22023';
    end if;
    if v_liquid and v_mode = 'ml' then
      select id into v_bottle_id from public.bottles
       where "productId" = v_product.id and "shopId" = p_shop_id
         and status = 'opened'
         and "bottleSize" = v_units and "remainingMl" = v_units
       order by "createdAt" desc nulls last, id desc
       limit 1;
      if v_bottle_id is null then
        raise exception 'Cannot %: the % ml opened bottle of "%" from this purchase has already been used, so its stock cannot be reversed exactly.',
          v_verb, trim(to_char(v_units, 'FM999999990.###')), v_product.name
          using errcode = '22023';
      end if;
      delete from public.bottles where id = v_bottle_id;
    elsif v_liquid then
      select count(*) into v_closed_count from public.bottles
       where "productId" = v_product.id and "shopId" = p_shop_id
         and status = 'closed'
         and coalesce("bottleSize", "remainingMl") = v_bottle_ml
         and coalesce("remainingMl", 0) >= v_bottle_ml;
      if v_closed_count < v_units then
        raise exception 'Cannot %: only % sealed %ml bottle(s) of "%" are left, but this purchase added %. A bottle has already been opened or sold.',
          v_verb, v_closed_count, trim(to_char(v_bottle_ml, 'FM999999990.###')),
          v_product.name, trim(to_char(v_units, 'FM999999990.###'))
          using errcode = '22023';
      end if;
      delete from public.bottles
       where id in (
         select id from public.bottles
          where "productId" = v_product.id and "shopId" = p_shop_id
            and status = 'closed'
            and coalesce("bottleSize", "remainingMl") = v_bottle_ml
            and coalesce("remainingMl", 0) >= v_bottle_ml
          order by "createdAt" desc nulls last, id desc
          limit v_units::integer);
    end if;
    v_after := v_before - v_stock_remove;
    if v_liquid then
      v_cur_cost := case when coalesce(v_product."unitCostPerMl", 0) > 0
                         then v_product."unitCostPerMl"
                         else greatest(coalesce(v_product."costPrice", 0), 0) / v_default_ml end;
      v_new_cost := case when v_after > 0
                         then greatest(0, (v_before * v_cur_cost - v_line_total) / v_after)
                         else v_cur_cost end;
      update public.products
         set "stockQuantity" = v_after,
             "unitCostPerMl" = round(v_new_cost, 4),
             "costPrice" = round(v_new_cost * v_default_ml, 2),
             "updatedAt" = now()
       where id = v_product.id and "shopId" = p_shop_id;
    else
      v_cur_cost := greatest(coalesce(v_product."costPrice", 0), 0);
      v_new_cost := case when v_after > 0
                         then greatest(0, (v_before * v_cur_cost - v_line_total) / v_after)
                         else v_cur_cost end;
      update public.products
         set "stockQuantity" = v_after,
             "costPrice" = round(v_new_cost, 2),
             "updatedAt" = now()
       where id = v_product.id and "shopId" = p_shop_id;
    end if;

    insert into public.inventory_logs (
      id, "shopId", "productId", "productName", type, action,
      "quantityChange", "previousStock", "newStock", change, "mlChange", "newStockMl",
      reason, notes, "actorName", "userName", "actorRole",
      "createdAtClient", "createdAt", "createdBy")
    values (
      gen_random_uuid()::text, p_shop_id, v_product.id, v_product.name,
      'adjustment', 'adjustment', -v_units, v_before, v_after, -v_stock_remove,
      case when v_liquid then -v_stock_remove end,
      case when v_liquid then v_after end,
      left(p_reason, 200),
      left(p_notes_prefix || ': ' || v_units
           || case when v_liquid and v_mode = 'ml' then ' ml reversed'
                   else ' unit(s) reversed' end, 1000),
      coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), v_uid::text);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 6. Create paths (base signatures). Bodies copied from their latest
--    definitions (create_bill 20261212020000, record_paid 20261212030000,
--    via-liability 20261214130000); only the duplicated inline stock
--    block is replaced by private.apply_inventory_items with the same
--    inventory-log reason/notes, and item rows now store entryMode /
--    bottleSizeMl / stockQuantityAdded. The Muse SQL 29 wrappers
--    (longer signatures, category forced) delegate here unchanged.
-- ---------------------------------------------------------------------
create or replace function public.create_bill(
  p_bill_id text, p_shop_id uuid, p_vendor_id text,
  p_kind text, p_category text, p_description text,
  p_amount numeric default null,
  p_bill_date timestamptz default null,
  p_due_date date default null,
  p_items jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_bill_date timestamptz := coalesce(p_bill_date, now());
  v_total numeric := 0;
  v_applied jsonb; v_line jsonb;
  v_vendor_name text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_bill_id), '') = '' then
    raise exception 'Bill id is required.' using errcode = '22023';
  end if;
  if exists (select 1 from public.bills where id = p_bill_id) then
    return jsonb_build_object('status', 'duplicate', 'billId', p_bill_id);
  end if;
  select name into v_vendor_name from public.vendors
   where id = p_vendor_id and "shopId" = p_shop_id and "isActive";
  if not found then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  if p_kind not in ('expense', 'inventory') then
    raise exception 'Bill kind must be expense or inventory.' using errcode = '22023';
  end if;
  if v_bill_date > now() + interval '10 minutes' then v_bill_date := now(); end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  if p_kind = 'expense' then
    if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount)
       or p_amount >= 1000000000000 then
      raise exception 'Bill amount must be a whole number of rupees above 0.'
        using errcode = '22023';
    end if;
    v_total := p_amount;
  else
    if p_items is null or jsonb_typeof(p_items) <> 'array'
       or jsonb_array_length(p_items) = 0 then
      raise exception 'An inventory bill needs at least one item.' using errcode = '22023';
    end if;
    v_applied := private.apply_inventory_items(
      p_shop_id, p_items,
      'Purchase bill from ' || v_vendor_name,
      'Bill ' || p_bill_id);
    v_total := (v_applied->>'total')::numeric;
  end if;

  insert into public.bills (
    id, "shopId", "vendorId", kind, category, description, amount,
    "billDate", "dueDate", status, "actorName", "actorRole", "createdBy")
  values (
    p_bill_id, p_shop_id, p_vendor_id, p_kind,
    coalesce(nullif(btrim(coalesce(p_category,'')), ''), 'Miscellaneous'),
    coalesce(p_description, ''), v_total, v_bill_date, p_due_date, 'unpaid',
    coalesce(v_actor_name, 'System'), coalesce(v_actor_role, 'admin'), v_uid::text);

  if p_kind = 'inventory' then
    for v_line in select * from jsonb_array_elements(v_applied->'lines') loop
      insert into public.bill_items
        (id, "shopId", "billId", "productId", "productName", units,
         "unitPrice", "lineTotal", "entryMode", "bottleSizeMl",
         "stockQuantityAdded")
      values (gen_random_uuid()::text, p_shop_id, p_bill_id,
              v_line->>'productId', v_line->>'productName',
              (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
              (v_line->>'lineTotal')::numeric, v_line->>'entryMode',
              (v_line->>'bottleSizeMl')::numeric,
              (v_line->>'stockQuantityAdded')::numeric);
    end loop;
  end if;

  return jsonb_build_object('status', 'applied', 'billId', p_bill_id, 'amount', v_total);
end $$;

create or replace function public.record_paid_inventory_expense(
  p_expense_id text, p_tx_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text,
  p_expense_date timestamptz, p_account_id text, p_items jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text;
  v_exp_date timestamptz := coalesce(p_expense_date, now());
  v_total numeric := 0;
  v_applied jsonb; v_line jsonb;
  v_vendor_name text; v_description text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_expense_id), '') = '' or coalesce(btrim(p_tx_id), '') = '' then
    raise exception 'Expense id and transaction id are required.' using errcode = '22023';
  end if;
  -- Idempotent retry: same expense id changes nothing a second time.
  if exists (select 1 from public.expenses where id = p_expense_id) then
    return jsonb_build_object('status', 'duplicate', 'expenseId', p_expense_id);
  end if;
  if exists (select 1 from public.finance_transactions where id = p_tx_id) then
    raise exception 'Transaction id already used. Please retry the purchase.'
      using errcode = '22023';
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

  -- Paid-from account first: cashier = Shop Cash only, admin = any
  -- writable account. Raises before any stock is touched.
  v_acc := private.finance_check_write_account(p_shop_id, p_account_id);
  perform 1 from public.finance_accounts where id = p_account_id for update;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  v_description := coalesce(nullif(btrim(coalesce(p_description, '')), ''),
                            'Inventory purchase from ' || v_vendor_name);

  v_applied := private.apply_inventory_items(
    p_shop_id, p_items,
    'Paid inventory purchase from ' || v_vendor_name,
    'Expense ' || p_expense_id);
  v_total := (v_applied->>'total')::numeric;

  insert into public.expenses (
    id, "shopId", category, description, amount, "expenseDate",
    "paidFromAccountId", "vendorId", "createdAtClient", "createdAt",
    "updatedAt", "actorName", "actorRole", "createdBy")
  values (
    p_expense_id, p_shop_id,
    coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
    v_description, v_total, v_exp_date, p_account_id, p_vendor_id,
    to_char(v_exp_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(), now(), coalesce(v_actor_name, 'System'),
    coalesce(v_actor_role, 'admin'), v_uid::text);

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", type, direction, amount,
    category, "paidTo", description, notes, "referenceId", "referenceType",
    "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
  values (
    p_tx_id, p_shop_id, v_acc."ownerShopId", p_account_id, 'expense', 'out', v_total,
    coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
    v_vendor_name, v_description,
    'Paid inventory expense ' || p_expense_id,
    p_expense_id, 'expense', coalesce(v_actor_name, 'System'),
    coalesce(v_actor_role, 'admin'), v_uid::text, v_exp_date, now(), now());

  for v_line in select * from jsonb_array_elements(v_applied->'lines') loop
    insert into public.expense_items
      (id, "shopId", "expenseId", "productId", "productName", units,
       "unitPrice", "lineTotal", "entryMode", "bottleSizeMl",
       "stockQuantityAdded")
    values (gen_random_uuid()::text, p_shop_id, p_expense_id,
            v_line->>'productId', v_line->>'productName',
            (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
            (v_line->>'lineTotal')::numeric, v_line->>'entryMode',
            (v_line->>'bottleSizeMl')::numeric,
            (v_line->>'stockQuantityAdded')::numeric);
  end loop;

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id,
                            'amount', v_total);
end $$;

create or replace function public.record_inventory_expense_via_liability(
  p_expense_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text,
  p_expense_date timestamptz, p_items jsonb,
  p_source_type text, p_source_id text, p_source_label text default null,
  p_reference text default null, p_note text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_exp_date timestamptz := coalesce(p_expense_date, now());
  v_total numeric := 0;
  v_applied jsonb; v_line jsonb;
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

  v_description := coalesce(nullif(btrim(coalesce(p_description, '')), ''),
                            'Inventory purchase from ' || v_vendor_name);

  v_applied := private.apply_inventory_items(
    p_shop_id, p_items,
    'Paid inventory purchase from ' || v_vendor_name,
    'Expense ' || p_expense_id);
  v_total := (v_applied->>'total')::numeric;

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

  for v_line in select * from jsonb_array_elements(v_applied->'lines') loop
    insert into public.expense_items
      (id, "shopId", "expenseId", "productId", "productName", units,
       "unitPrice", "lineTotal", "entryMode", "bottleSizeMl",
       "stockQuantityAdded")
    values (gen_random_uuid()::text, p_shop_id, p_expense_id,
            v_line->>'productId', v_line->>'productName',
            (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
            (v_line->>'lineTotal')::numeric, v_line->>'entryMode',
            (v_line->>'bottleSizeMl')::numeric,
            (v_line->>'stockQuantityAdded')::numeric);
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

-- ---------------------------------------------------------------------
-- 7. Edit / delete paths (base signatures). Bodies copied from their
--    latest definitions (update_bill 20261212050000,
--    update_paid_inventory_expense 20261214130000, delete_bill /
--    delete_expense 20261212040000); only the old-line aggregation
--    now groups by entryMode/bottleSizeMl and passes the stored
--    stockQuantityAdded to reversal (null if any grouped line lacks
--    it, keeping the legacy derivation), and edited item rows store
--    the new columns. Muse SQL 29 wrappers delegate here unchanged.
-- ---------------------------------------------------------------------
create or replace function public.update_bill(
  p_bill_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text,
  p_amount numeric default null,
  p_bill_date timestamptz default null,
  p_due_date date default null,
  p_items jsonb default null,
  p_edit_id text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_bill public.bills%rowtype;
  v_vendor_name text;
  v_new_total numeric := 0;
  v_paid numeric;
  v_status text;
  v_bill_date timestamptz;
  v_old_items jsonb; v_applied jsonb; v_line jsonb;
  v_snapshot_reason text := 'bill edit (before)' ||
    coalesce(':' || nullif(btrim(coalesce(p_edit_id, '')), ''), '');
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit bills.' using errcode = '42501';
  end if;
  select * into v_bill from public.bills
   where id = p_bill_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'billId', p_bill_id);
  end if;
  if nullif(btrim(coalesce(p_edit_id, '')), '') is not null and exists (
       select 1 from private.deleted_rows
        where "table" = 'bills' and "rowId" = p_bill_id
          and reason = v_snapshot_reason) then
    return jsonb_build_object('status', 'duplicate', 'billId', p_bill_id);
  end if;
  if v_bill.status = 'void' then
    raise exception 'This bill is void and cannot be edited.' using errcode = '22023';
  end if;

  -- Vendor: must exist in this shop; a deactivated vendor may stay
  -- (unchanged), but switching TO a deactivated vendor is refused.
  select name into v_vendor_name from public.vendors
   where id = p_vendor_id and "shopId" = p_shop_id
     and ("isActive" or id = v_bill."vendorId");
  if not found then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;

  select coalesce(sum(amount), 0) into v_paid from public.bill_payments
   where "billId" = p_bill_id and "reversedAt" is null;
  v_paid := greatest(v_paid, v_bill."amountPaid");

  if p_vendor_id <> v_bill."vendorId" and v_paid > 0 then
    raise exception 'The vendor cannot be changed because Rs % has already been paid to the current vendor. Reverse the payment first, then change the vendor.',
      v_paid using errcode = '22023';
  end if;

  if v_bill.kind = 'expense' then
    if p_items is not null and jsonb_typeof(p_items) = 'array'
       and jsonb_array_length(p_items) > 0 then
      raise exception 'A simple bill cannot become an inventory bill by editing. Delete it and create an inventory bill instead.'
        using errcode = '22023';
    end if;
    if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount)
       or p_amount >= 1000000000000 then
      raise exception 'Bill amount must be a whole number of rupees above 0.'
        using errcode = '22023';
    end if;
    v_new_total := p_amount;
  else
    if p_items is null or jsonb_typeof(p_items) <> 'array'
       or jsonb_array_length(p_items) = 0 then
      raise exception 'An inventory bill needs at least one item. Its amount comes from the item lines.'
        using errcode = '22023';
    end if;
    select coalesce(sum(round(((i->>'units')::numeric) * ((i->>'unitPrice')::numeric), 2)), 0)
      into v_new_total
      from jsonb_array_elements(p_items) i;
    if v_new_total <= 0 or v_new_total <> trunc(v_new_total)
       or v_new_total >= 1000000000000 then
      raise exception 'Inventory bill total must be a whole number of rupees above 0.'
        using errcode = '22023';
    end if;
  end if;

  if v_new_total < v_paid then
    raise exception 'The bill amount cannot go below Rs %, which has already been paid. Reverse the payment first, then edit the amount.',
      v_paid using errcode = '22023';
  end if;

  v_bill_date := coalesce(p_bill_date, v_bill."billDate");
  if v_bill_date > now() + interval '10 minutes' then v_bill_date := now(); end if;

  -- Audit snapshot of the before state (bill + item lines).
  select coalesce(jsonb_agg(to_jsonb(bi) order by bi."createdAt"), '[]'::jsonb)
    into v_old_items
    from public.bill_items bi where bi."billId" = p_bill_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('bills', v_bill.id, p_shop_id,
          jsonb_build_object('bill', to_jsonb(v_bill), 'items', v_old_items),
          v_uid, private.client_build(), v_snapshot_reason);

  if v_bill.kind = 'inventory' then
    -- Reverse old lines (blocks naming the product if sold/opened),
    -- then apply the new lines. One transaction: a block anywhere
    -- rolls the whole edit back.
    perform private.reverse_inventory_items(
      p_shop_id,
      (select coalesce(jsonb_agg(jsonb_build_object(
                'productId', agg."productId", 'productName', agg."productName",
                'units', agg.units, 'lineTotal', agg."lineTotal",
                'entryMode', agg."entryMode", 'bottleSizeMl', agg."bottleSizeMl",
                'stockQuantityAdded', agg."stockQuantityAdded")), '[]'::jsonb)
         from (select "productId", max("productName") as "productName",
                      sum(units) as units, sum("lineTotal") as "lineTotal",
                      "entryMode", "bottleSizeMl",
                      case when count(*) = count("stockQuantityAdded")
                           then sum("stockQuantityAdded") end
                        as "stockQuantityAdded"
                 from public.bill_items where "billId" = p_bill_id
                group by "productId", "entryMode", "bottleSizeMl") agg),
      'Bill edited — old stock reversed',
      'Edited bill ' || p_bill_id || ' from ' || v_vendor_name,
      'edit');
    delete from public.bill_items where "billId" = p_bill_id;
    v_applied := private.apply_inventory_items(
      p_shop_id, p_items,
      'Bill edited — new stock applied',
      'Edited bill ' || p_bill_id || ' from ' || v_vendor_name);
    v_new_total := (v_applied->>'total')::numeric;
    for v_line in select * from jsonb_array_elements(v_applied->'lines') loop
      insert into public.bill_items
        (id, "shopId", "billId", "productId", "productName", units,
         "unitPrice", "lineTotal", "entryMode", "bottleSizeMl",
         "stockQuantityAdded")
      values (gen_random_uuid()::text, p_shop_id, p_bill_id,
              v_line->>'productId', v_line->>'productName',
              (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
              (v_line->>'lineTotal')::numeric, v_line->>'entryMode',
              (v_line->>'bottleSizeMl')::numeric,
              (v_line->>'stockQuantityAdded')::numeric);
    end loop;
  end if;

  v_status := case when v_paid <= 0 then 'unpaid'
                   when v_paid >= v_new_total then 'paid'
                   else 'partly_paid' end;
  -- recurringTemplateId / recurringPeriod deliberately untouched:
  -- editing this bill never changes the template or regenerates it.
  update public.bills
     set "vendorId" = p_vendor_id,
         category = coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Miscellaneous'),
         description = coalesce(p_description, ''),
         amount = v_new_total,
         "amountPaid" = v_paid,
         "billDate" = v_bill_date,
         "dueDate" = p_due_date,
         status = v_status,
         "updatedAt" = now()
   where id = p_bill_id and "shopId" = p_shop_id;

  return jsonb_build_object('status', 'applied', 'billId', p_bill_id,
                            'amount', v_new_total, 'billStatus', v_status,
                            'balance', v_new_total - v_paid);
end $$;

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
              'units', agg.units, 'lineTotal', agg."lineTotal",
              'entryMode', agg."entryMode", 'bottleSizeMl', agg."bottleSizeMl",
              'stockQuantityAdded', agg."stockQuantityAdded")), '[]'::jsonb)
       from (select "productId", max("productName") as "productName",
                    sum(units) as units, sum("lineTotal") as "lineTotal",
                    "entryMode", "bottleSizeMl",
                    case when count(*) = count("stockQuantityAdded")
                         then sum("stockQuantityAdded") end
                      as "stockQuantityAdded"
               from public.expense_items where "expenseId" = p_expense_id
              group by "productId", "entryMode", "bottleSizeMl") agg),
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
      (id, "shopId", "expenseId", "productId", "productName", units,
       "unitPrice", "lineTotal", "entryMode", "bottleSizeMl",
       "stockQuantityAdded")
    values (gen_random_uuid()::text, p_shop_id, p_expense_id,
            v_line->>'productId', v_line->>'productName',
            (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
            (v_line->>'lineTotal')::numeric, v_line->>'entryMode',
            (v_line->>'bottleSizeMl')::numeric,
            (v_line->>'stockQuantityAdded')::numeric);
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

create or replace function public.delete_bill(p_bill_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_bill public.bills%rowtype;
  v_items jsonb;
  v_vendor_name text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete bills.' using errcode = '42501';
  end if;
  select * into v_bill from public.bills
   where id = p_bill_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'billId', p_bill_id);
  end if;
  if v_bill."amountPaid" > 0
     or exists (select 1 from public.bill_payments
                 where "billId" = p_bill_id and "reversedAt" is null) then
    raise exception 'This bill cannot be deleted because a payment has been recorded against it. Reverse the payment first, then delete the bill.'
      using errcode = '22023';
  end if;
  select name into v_vendor_name from public.vendors where id = v_bill."vendorId";
  if v_bill.kind = 'inventory' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'productId', agg."productId", 'productName', agg."productName",
             'units', agg.units, 'lineTotal', agg."lineTotal",
             'entryMode', agg."entryMode", 'bottleSizeMl', agg."bottleSizeMl",
             'stockQuantityAdded', agg."stockQuantityAdded")), '[]'::jsonb)
      into v_items
      from (select "productId", max("productName") as "productName",
                   sum(units) as units, sum("lineTotal") as "lineTotal",
                   "entryMode", "bottleSizeMl",
                   case when count(*) = count("stockQuantityAdded")
                        then sum("stockQuantityAdded") end
                     as "stockQuantityAdded"
              from public.bill_items where "billId" = p_bill_id
             group by "productId", "entryMode", "bottleSizeMl") agg;
    perform private.reverse_inventory_items(
      p_shop_id, v_items,
      'Bill deleted — stock reversed',
      'Deleted bill ' || p_bill_id || ' from ' || coalesce(v_vendor_name, 'vendor'));
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('bills', v_bill.id, p_shop_id, to_jsonb(v_bill), v_uid, private.client_build(), 'bill delete');
  -- Reversed payment rows reference the bill; archive and remove them
  -- so reverse-then-delete works. The original payment and reversal
  -- finance transactions stay in account history untouched.
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  select 'bill_payments', bp.id, p_shop_id, to_jsonb(bp), v_uid,
         private.client_build(), 'reversed payment removed with bill delete'
    from public.bill_payments bp
   where bp."billId" = p_bill_id and bp."reversedAt" is not null;
  delete from public.bill_payments
   where "billId" = p_bill_id and "reversedAt" is not null;
  delete from public.bills where id = p_bill_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'billId', p_bill_id);
end $$;

create or replace function public.delete_expense(
  p_expense_id text,
  p_shop_id uuid,
  p_rev_tx_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_old        public.expenses%rowtype;
  v_acc        public.finance_accounts%rowtype;
  v_actor_name text;
  v_actor_role text;
  v_items      jsonb;
  v_vendor_name text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete expenses.' using errcode = '42501';
  end if;

  select * into v_old from public.expenses
   where id = p_expense_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'expenseId', p_expense_id);
  end if;

  -- Inventory purchase: reverse the stock the purchase added, or
  -- block with the product name. expense_items cascade on delete,
  -- so this must happen before the expense row goes.
  select coalesce(jsonb_agg(jsonb_build_object(
           'productId', agg."productId", 'productName', agg."productName",
           'units', agg.units, 'lineTotal', agg."lineTotal",
           'entryMode', agg."entryMode", 'bottleSizeMl', agg."bottleSizeMl",
           'stockQuantityAdded', agg."stockQuantityAdded")), '[]'::jsonb)
    into v_items
    from (select "productId", max("productName") as "productName",
                 sum(units) as units, sum("lineTotal") as "lineTotal",
                 "entryMode", "bottleSizeMl",
                 case when count(*) = count("stockQuantityAdded")
                      then sum("stockQuantityAdded") end
                   as "stockQuantityAdded"
            from public.expense_items where "expenseId" = p_expense_id
           group by "productId", "entryMode", "bottleSizeMl") agg;
  if jsonb_array_length(v_items) > 0 then
    select name into v_vendor_name from public.vendors where id = v_old."vendorId";
    perform private.reverse_inventory_items(
      p_shop_id, v_items,
      'Inventory expense deleted — stock reversed',
      'Deleted inventory expense ' || p_expense_id ||
        coalesce(' from ' || v_vendor_name, ''));
  end if;

  delete from public.expenses
   where id = p_expense_id and "shopId" = p_shop_id;

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('expenses', v_old.id, p_shop_id, to_jsonb(v_old), v_uid, private.client_build(), 'expense delete');

  if v_old."paidFromAccountId" is not null then
    select * into v_acc from public.finance_accounts where id = v_old."paidFromAccountId" for update;
    if found then
      select p.username, p.role into v_actor_name, v_actor_role from public.profiles p where p.id = v_uid;
      insert into public.finance_transactions (
        id, "shopId", "ownerShopId", "accountId", type, direction, amount,
        category, description, "referenceId", "referenceType",
        "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
      )
      values (
        coalesce(nullif(btrim(coalesce(p_rev_tx_id, '')), ''), 'rev:exp:' || v_old.id),
        p_shop_id, v_acc."ownerShopId", v_old."paidFromAccountId", 'expenseReversal', 'in', v_old.amount,
        v_old.category, 'Expense deleted (reversed): ' || coalesce(v_old.description, v_old.category, ''),
        v_old.id, 'expenseReversal', coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
        v_uid::text, now(), now(), now()
      )
      on conflict (id) do nothing;
    end if;
  end if;

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id);
end;
$$;

revoke all on function private.apply_inventory_items(uuid, jsonb, text, text) from public, anon, authenticated;
revoke all on function private.reverse_inventory_items(uuid, jsonb, text, text, text) from public, anon, authenticated;
revoke all on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb) from public, anon;
revoke all on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text) from public, anon;
revoke all on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb) from public, anon;
revoke all on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) from public, anon;
revoke all on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text) from public, anon;
revoke all on function public.delete_bill(text, uuid) from public, anon;
revoke all on function public.delete_expense(text, uuid, text) from public, anon;
grant execute on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb) to authenticated;
grant execute on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text) to authenticated;
grant execute on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb) to authenticated;
grant execute on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) to authenticated;
grant execute on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text) to authenticated;
grant execute on function public.delete_bill(text, uuid) to authenticated;
grant execute on function public.delete_expense(text, uuid, text) to authenticated;

notify pgrst, 'reload schema';

commit;
