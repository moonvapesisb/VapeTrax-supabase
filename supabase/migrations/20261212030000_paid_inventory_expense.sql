-- Created by Muse (Sheru) — Muse SQL 3: Paid inventory expense
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212030000_paid_inventory_expense.sql
-- Bills & Vendors, step 3: one-step PAID inventory expense.
-- Apply AFTER 20261212010000 and 20261212020000.
--
-- User decision (12 Dec 2026): inventory option must be in BOTH
-- Expense and Bill, because sometimes the purchase is paid in cash
-- immediately.
--
-- Why a direct expense + expense_items, not create_bill + pay_bill:
--   * pay_bill is ADMIN ONLY, but a cashier may record a paid expense
--     from Shop Cash (existing rule). Reusing pay_bill would block
--     cashier cash purchases.
--   * Daily expense totals and the Expenses list read the expenses
--     table. A bill + payment would not appear there, and adding an
--     expense row as well would double-count (bills created that day
--     + paid expenses that day).
--   * So: one expense row (vendorId set), expense_items lines, stock
--     up once, one finance debit. Vendor ledger shows the paid
--     expense as purchase + payment with zero payable effect.
--
-- Rules enforced here:
--   * Vendor required. Items select EXISTING products of that shop
--     only (new products are added in Products, never in this form).
--   * Stock increases, product cost = weighted average. E-liquid:
--     units = sealed bottles, stockQuantity is ml, closed bottle
--     rows are created — identical to create_bill inventory handling.
--   * Paid-from account via private.finance_check_write_account:
--     cashier = Shop Cash only, admin = any writable account.
--   * Client-supplied expense id makes it idempotent: a retry with
--     the same id returns 'duplicate' and changes nothing (no second
--     stock increase, no second payment).
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.vendors') is null or to_regclass('public.bills') is null then
    raise exception 'apply 20261212010000_bills_vendors.sql first';
  end if;
  if to_regprocedure('public.create_bill(text,uuid,text,text,text,text,numeric,timestamptz,date,jsonb)') is null then
    raise exception 'apply 20261212020000_bills_vendors_rpc.sql first';
  end if;
  if to_regprocedure('private.finance_check_write_account(uuid,text)') is null then
    raise exception 'apply 20261127100000_cash_and_bank_management.sql first';
  end if;
end $$;

-- Inventory purchase line items for a paid expense. Mirrors bill_items.
create table if not exists public.expense_items (
  "id"          text primary key,
  "shopId"      uuid not null references auth.users(id),
  "expenseId"   text not null references public.expenses("id") on delete cascade,
  "productId"   text not null references public.products("id"),
  "productName" text not null default '',
  "units"       numeric not null check ("units" > 0),
  "unitPrice"   numeric not null check ("unitPrice" >= 0),
  "lineTotal"   numeric not null check ("lineTotal" >= 0),
  "createdAt"   timestamptz not null default now()
);
create index if not exists expense_items_expense_idx
  on public.expense_items ("expenseId");
create index if not exists expense_items_shop_idx
  on public.expense_items ("shopId", "createdAt");

alter table public.expense_items enable row level security;
drop policy if exists expense_items_select on public.expense_items;
create policy expense_items_select on public.expense_items
  for select using (private.is_shop_member("shopId"));
grant select on table public.expense_items to authenticated;

-- ---------------------------------------------------------------------
-- One-step paid inventory expense. Shop member; account rules via
-- finance_check_write_account (cashier: Shop Cash only).
-- p_items: [{"productId":"...","units":2,"unitPrice":1595}, ...]
-- For e-liquid, units = sealed bottles and unitPrice = price per bottle.
-- ---------------------------------------------------------------------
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
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_unit_price numeric; v_line numeric;
  v_liquid boolean; v_size numeric; v_stock_add numeric;
  v_before numeric; v_old_cost numeric; v_new_cost numeric;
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

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id,
                            'amount', v_total);
end $$;

revoke all on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb) from public, anon;
grant execute on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb) to authenticated;

commit;
