-- Created by Muse (Sheru) — Muse SQL 5: Bills & expenses edit
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212050000_bills_expenses_edit.sql
-- Edit option for every bill and expense.
-- Apply AFTER 20261212010000-20261212040000 (already live; additive,
-- does not edit them).
--
-- User requirement (12 Dec 2026): 'We also need to have edit option
-- in every bill and expense'. Standing rules kept: everything added
-- stays deletable; recurring due becomes an unpaid bill to pay,
-- never a paid expense.
--
-- Semantics:
--   * update_bill: ADMIN ONLY (same as pay/delete). Vendor, category,
--     description, amount (simple), bill date, due date editable.
--     Inventory bill item lines editable (existing products only):
--     old stock is reversed and new stock applied in ONE transaction
--     with weighted-average cost and sealed-bottle handling; if the
--     old stock was already sold / a bottle opened, edit blocks
--     naming the product (same as delete). Kind cannot change
--     (simple <-> inventory): delete and re-enter instead.
--     Paid/partly-paid: new amount cannot go below amount already
--     paid — reverse the payment first. Vendor cannot change once
--     a payment exists (payments/ledger belong to the old vendor) —
--     reverse payments first, then change vendor. Status/balance
--     recomputed. Editing a recurring-generated bill changes that
--     bill only: template and period key are untouched, so no
--     duplicate is generated and future bills use template values.
--   * update_expense (replaced, old queued calls still resolve):
--     ADMIN ONLY as before (cashier adds expenses from Shop Cash;
--     admin edits — existing rule). Now also edits vendorId
--     (p_vendor_set distinguishes "clear vendor" from old queued
--     calls that do not mention vendor). Amount/account changes
--     refund the old account (expenseReversal) and debit the new
--     one (expense) — history is never silently rewritten.
--     Inventory purchase expenses are refused here; they must use
--     update_paid_inventory_expense so stock stays correct.
--   * update_paid_inventory_expense: ADMIN ONLY, online only (like
--     its delete). Vendor, items/units/unit price, paid-from
--     account, date, category, description editable. Stock delta
--     reverse+reapply, account reversal+new debit, vendor ledger
--     follows the expense row. Blocks naming the product if stock
--     sold / bottle opened. Idempotent per client edit id.
--   * update_recurring_bill: ADMIN ONLY. Amount, due day/next due
--     date, category, vendor, description, frequency editable.
--     Already-generated bills are unchanged; the next generated
--     bill uses the new values; period keys are untouched so no
--     duplicate generation. Moving nextDueDate into the past makes
--     generation catch up every missed period (existing rule).
--   * update_vendor already exists (20261212020000, admin only);
--     this migration only adds its edit UI counterpart client-side.
--   * Audit: every edit snapshots the BEFORE row (plus item lines
--     for inventory) into private.deleted_rows with reason
--     '<thing> edit (before)' — same archive pattern as deletes —
--     and bumps "updatedAt" where the column exists.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.bills') is null or to_regclass('public.vendors') is null
     or to_regclass('public.expense_items') is null then
    raise exception 'apply the Bills migrations 20261212010000 to 20261212040000 first';
  end if;
  if to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.reverse_inventory_items(uuid,jsonb,text,text)') is null then
    raise exception 'apply earlier security / Bills delete migrations first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- reverse_inventory_items: same body as 20261212040000, plus an
-- action verb so edit blocks say "Cannot edit:" instead of
-- "Cannot delete:". Old 4-argument callers (delete_bill,
-- delete_expense) resolve to the default verb 'delete'.
-- ---------------------------------------------------------------------
drop function if exists private.reverse_inventory_items(uuid, jsonb, text, text);
create or replace function private.reverse_inventory_items(
  p_shop_id uuid, p_items jsonb, p_reason text, p_notes_prefix text,
  p_action text default 'delete'
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_line_total numeric;
  v_liquid boolean; v_size numeric; v_stock_remove numeric;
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
    select * into v_product from public.products
     where id = v_item->>'productId' and "shopId" = p_shop_id;
    if not found then
      raise exception 'Cannot %: product "%" is no longer in this shop, so its stock cannot be reversed.',
        v_verb, coalesce(nullif(v_item->>'productName', ''), 'unknown') using errcode = '22023';
    end if;
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_size := case when v_liquid
                   then nullif(regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g'), '')::numeric
              end;
    if v_liquid and (v_size is null or v_size <= 0) then
      raise exception 'Cannot %: e-liquid product "%" has no bottle size. Fix it in Products first.',
        v_verb, v_product.name using errcode = '22023';
    end if;
    v_stock_remove := case when v_liquid then v_units * v_size else v_units end;
    v_before := coalesce(v_product."stockQuantity", 0);
    if v_before < v_stock_remove then
      raise exception 'Cannot %: only % of "%" is left in stock, but this purchase added %. The stock has already been sold or used.',
        v_verb, trim(to_char(v_before, 'FM999999990.###')), v_product.name,
        trim(to_char(v_stock_remove, 'FM999999990.###')) using errcode = '22023';
    end if;
    if v_liquid then
      select count(*) into v_closed_count from public.bottles
       where "productId" = v_product.id and "shopId" = p_shop_id
         and status = 'closed' and coalesce("remainingMl", 0) >= v_size;
      if v_closed_count < v_units then
        raise exception 'Cannot %: only % sealed bottle(s) of "%" are left, but this purchase added %. A bottle has already been opened or sold.',
          v_verb, v_closed_count, v_product.name, trim(to_char(v_units, 'FM999999990.###'))
          using errcode = '22023';
      end if;
      delete from public.bottles
       where id in (
         select id from public.bottles
          where "productId" = v_product.id and "shopId" = p_shop_id
            and status = 'closed' and coalesce("remainingMl", 0) >= v_size
          order by "createdAt" desc nulls last, id desc
          limit v_units::integer);
    end if;
    v_after := v_before - v_stock_remove;
    if v_liquid then
      v_cur_cost := case when coalesce(v_product."unitCostPerMl", 0) > 0
                         then v_product."unitCostPerMl"
                         else greatest(coalesce(v_product."costPrice", 0), 0) / v_size end;
      v_new_cost := case when v_after > 0
                         then greatest(0, (v_before * v_cur_cost - v_line_total) / v_after)
                         else v_cur_cost end;
      update public.products
         set "stockQuantity" = v_after,
             "unitCostPerMl" = round(v_new_cost, 4),
             "costPrice" = round(v_new_cost * v_size, 2),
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
      left(p_notes_prefix || ': ' || v_units || ' unit(s) reversed', 1000),
      coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), v_uid::text);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Shared stock apply for edited inventory lines. Mirrors the
-- create_bill / record_paid_inventory_expense stock handling exactly
-- (weighted-average cost; e-liquid units = sealed bottles,
-- stockQuantity is ml, closed bottle rows created).
-- p_items: [{"productId","units","unitPrice"}, ...]
-- Returns {"total": n, "lines":[{productId,productName,units,
-- unitPrice,lineTotal}, ...]} so the caller can store item rows.
-- ---------------------------------------------------------------------
create or replace function private.apply_inventory_items(
  p_shop_id uuid, p_items jsonb, p_reason text, p_notes_prefix text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_unit_price numeric; v_line numeric;
  v_liquid boolean; v_size numeric; v_stock_add numeric;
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
    if lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid'
       and v_units <> trunc(v_units) then
      raise exception 'E-liquid units are whole sealed bottles.' using errcode = '22023';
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

    v_lines := v_lines || jsonb_build_object(
      'productId', v_product.id, 'productName', v_product.name,
      'units', v_units, 'unitPrice', v_unit_price, 'lineTotal', v_line);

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
      left(p_notes_prefix || ': ' || v_units || ' unit(s) x Rs ' || v_unit_price, 1000),
      coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      now(), v_uid::text);
  end loop;

  return jsonb_build_object('total', v_total, 'lines', v_lines);
end $$;

-- ---------------------------------------------------------------------
-- Edit bill — ADMIN ONLY. p_edit_id makes a retry idempotent: the
-- before-snapshot is tagged with it, and a second call with the same
-- edit id returns 'duplicate' and changes nothing.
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
                'units', agg.units, 'lineTotal', agg."lineTotal")), '[]'::jsonb)
         from (select "productId", max("productName") as "productName",
                      sum(units) as units, sum("lineTotal") as "lineTotal"
                 from public.bill_items where "billId" = p_bill_id
                group by "productId") agg),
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
        (id, "shopId", "billId", "productId", "productName", units, "unitPrice", "lineTotal")
      values (gen_random_uuid()::text, p_shop_id, p_bill_id,
              v_line->>'productId', v_line->>'productName',
              (v_line->>'units')::numeric, (v_line->>'unitPrice')::numeric,
              (v_line->>'lineTotal')::numeric);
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

-- ---------------------------------------------------------------------
-- Edit recurring template — ADMIN ONLY. Generated bills unchanged;
-- next generated bill uses the new values; period keys untouched.
-- ---------------------------------------------------------------------
create or replace function public.update_recurring_bill(
  p_id text, p_shop_id uuid, p_vendor_id text, p_category text,
  p_description text, p_amount numeric, p_frequency text,
  p_due_day integer, p_next_due_date date
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_tpl public.recurring_bills%rowtype;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit recurring bills.' using errcode = '42501';
  end if;
  select * into v_tpl from public.recurring_bills
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'recurringBillId', p_id);
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount)
     or p_amount >= 1000000000000 then
    raise exception 'Recurring amount must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;
  if p_frequency not in ('monthly', 'weekly') or p_next_due_date is null then
    raise exception 'Frequency must be monthly or weekly, with a next due date.'
      using errcode = '22023';
  end if;
  if p_due_day is not null and (p_due_day < 1 or p_due_day > 31) then
    raise exception 'Due day must be between 1 and 31.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.vendors
                  where id = p_vendor_id and "shopId" = p_shop_id
                    and ("isActive" or id = v_tpl."vendorId")) then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('recurring_bills', v_tpl.id, p_shop_id, to_jsonb(v_tpl), auth.uid(),
          private.client_build(), 'recurring bill edit (before)');
  update public.recurring_bills
     set "vendorId" = p_vendor_id,
         category = coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Miscellaneous'),
         description = coalesce(p_description, ''),
         amount = p_amount,
         frequency = p_frequency,
         "dueDay" = p_due_day,
         "nextDueDate" = p_next_due_date,
         "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'recurringBillId', p_id);
end $$;

-- ---------------------------------------------------------------------
-- Edit simple expense: update_expense replaced with vendor support.
-- Old queued calls (9 named arguments, no vendor mention) resolve
-- to this function with p_vendor_set = false and keep the vendor.
-- New calls pass p_vendor_set = true and p_vendor_id (null clears).
-- Inventory purchase expenses are refused: stock-linked edits must
-- go through update_paid_inventory_expense.
-- ---------------------------------------------------------------------
drop function if exists public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text);
create or replace function public.update_expense(
  p_expense_id text,
  p_shop_id uuid,
  p_category text,
  p_description text,
  p_amount numeric,
  p_expense_date timestamptz,
  p_account_id text default null,
  p_rev_tx_id text default null,
  p_new_tx_id text default null,
  p_vendor_id text default null,
  p_vendor_set boolean default false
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
  v_acc_old    public.finance_accounts%rowtype;
  v_acc_new    public.finance_accounts%rowtype;
  v_actor_name text;
  v_actor_role text;
  v_exp_date   timestamptz := coalesce(p_expense_date, now());
  v_target_acc text;
  v_vendor_id  text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit expenses.' using errcode = '42501';
  end if;
  if p_amount is null or p_amount = 'NaN'::numeric or abs(p_amount) = 'Infinity'::numeric
     or p_amount <= 0 or p_amount <> trunc(p_amount) or p_amount >= 1000000000000 then
    raise exception 'Expense amount must be a whole number of rupees above 0.' using errcode = '22023';
  end if;

  select * into v_old from public.expenses where id = p_expense_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'expenseId', p_expense_id);
  end if;
  if exists (select 1 from public.expense_items where "expenseId" = p_expense_id) then
    raise exception 'This is an inventory purchase expense. Edit it from the Expenses list so stock and cost are adjusted with it.'
      using errcode = '22023';
  end if;

  v_target_acc := coalesce(nullif(btrim(coalesce(p_account_id, '')), ''), v_old."paidFromAccountId");
  v_vendor_id := case when coalesce(p_vendor_set, false)
                      then nullif(btrim(coalesce(p_vendor_id, '')), '')
                      else v_old."vendorId" end;
  if v_vendor_id is not null and not exists (
       select 1 from public.vendors
        where id = v_vendor_id and "shopId" = p_shop_id
          and ("isActive" or id = v_old."vendorId")) then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  if v_exp_date > now() + interval '10 minutes' then v_exp_date := now(); end if;
  select p.username, p.role into v_actor_name, v_actor_role from public.profiles p where p.id = v_uid;

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('expenses', v_old.id, p_shop_id, to_jsonb(v_old), v_uid,
          private.client_build(), 'expense edit (before)');

  update public.expenses
     set category            = p_category,
         description         = p_description,
         amount              = p_amount,
         "expenseDate"       = v_exp_date,
         "paidFromAccountId" = v_target_acc,
         "vendorId"          = v_vendor_id,
         "actorName"         = coalesce(v_actor_name, "actorName"),
         "actorRole"         = coalesce(v_actor_role, "actorRole"),
         "updatedAt"         = now()
   where id = p_expense_id and "shopId" = p_shop_id;

  if v_old."paidFromAccountId" is null and v_target_acc is null then
    return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id);
  end if;

  if v_old."paidFromAccountId" is not null
     and (v_old.amount <> p_amount or v_old."paidFromAccountId" <> v_target_acc) then
    perform 1 from public.finance_accounts where id = v_old."paidFromAccountId" for update;
    select * into v_acc_old from public.finance_accounts where id = v_old."paidFromAccountId";
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
    )
    values (
      coalesce(nullif(btrim(coalesce(p_rev_tx_id, '')), ''), gen_random_uuid()::text),
      p_shop_id, v_acc_old."ownerShopId", v_old."paidFromAccountId", 'expenseReversal', 'in', v_old.amount,
      v_old.category, 'Expense edited (reversed): ' || coalesce(v_old.description, v_old.category, ''),
      p_expense_id, 'expenseReversal', coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, now(), now(), now()
    )
    on conflict (id) do nothing;
  end if;

  if v_target_acc is not null
     and (v_old."paidFromAccountId" is null or v_old.amount <> p_amount or v_old."paidFromAccountId" <> v_target_acc) then
    v_acc_new := private.finance_check_write_account(p_shop_id, v_target_acc);
    perform 1 from public.finance_accounts where id = v_target_acc for update;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
    )
    values (
      coalesce(nullif(btrim(coalesce(p_new_tx_id, '')), ''), gen_random_uuid()::text),
      p_shop_id, v_acc_new."ownerShopId", v_target_acc, 'expense', 'out', p_amount,
      p_category, coalesce(nullif(btrim(coalesce(p_description, '')), ''), 'Expense: ' || coalesce(p_category, 'General')),
      p_expense_id, 'expense', coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, v_exp_date, now(), now()
    )
    on conflict (id) do nothing;
  end if;

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id);
end;
$$;

-- ---------------------------------------------------------------------
-- Edit paid inventory expense — ADMIN ONLY, online only.
-- Stock delta reverse+reapply, account reversal+new debit when
-- amount/account changes, vendor ledger follows the expense row.
-- Idempotent per client edit id (snapshot tag + derived tx ids).
-- ---------------------------------------------------------------------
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

  v_target_acc := coalesce(nullif(btrim(coalesce(p_account_id, '')), ''),
                           v_old."paidFromAccountId");
  if v_target_acc is null then
    raise exception 'Please select a payment account.' using errcode = '22023';
  end if;
  v_ledger_changed := v_old.amount <> v_new_total
                      or v_old."paidFromAccountId" is distinct from v_target_acc;
  if v_ledger_changed then
    -- Account rules before any stock moves (admin: any writable
    -- account; the helper also rejects archived/foreign accounts).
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

revoke all on function private.reverse_inventory_items(uuid, jsonb, text, text, text) from public, anon, authenticated;
revoke all on function private.apply_inventory_items(uuid, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text) from public, anon;
revoke all on function public.update_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date) from public, anon;
revoke all on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean) from public, anon;
revoke all on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) from public, anon;

grant execute on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text) to authenticated;
grant execute on function public.update_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date) to authenticated;
grant execute on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean) to authenticated;
grant execute on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text) to authenticated;

commit;
