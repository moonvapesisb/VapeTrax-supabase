-- Created by Muse (Sheru) — Muse SQL 2: Bills & Vendors RPCs
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212020000_bills_vendors_rpc.sql
-- Bills & Vendors, step 2: RPCs. Apply AFTER 20261212010000.
--
-- Rules enforced here (user, 12 Dec 2026):
--   * Cashier or admin can CREATE a bill; ADMIN ONLY can pay a bill.
--   * Inventory bill items select EXISTING products of that shop only
--     (new products are added in Products, never in the bill form).
--   * Stock increases on bill creation; product cost = weighted
--     average. E-liquid: units = sealed bottles, stockQuantity is ml,
--     closed bottle rows are created (mirrors shop-transfer code).
--   * Bill payment debits the paid-from finance account (type
--     'expense', referenceType 'expense', referenceId = payment id;
--     notes carry the bill id) — the existing finance constraints do
--     not allow a 'billPayment' type/reference, so none is invented.
--   * Client-supplied ids make every create/pay idempotent: a retry
--     with the same id returns 'duplicate' and changes nothing.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.bills') is null or to_regclass('public.vendors') is null then
    raise exception 'apply 20261212010000_bills_vendors.sql first';
  end if;
  if to_regprocedure('private.finance_check_write_account(uuid,text)') is null then
    raise exception 'apply 20261127100000_cash_and_bank_management.sql first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Vendors
-- ---------------------------------------------------------------------
create or replace function public.create_vendor(
  p_id text, p_shop_id uuid, p_name text,
  p_phone text default null, p_email text default null, p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_id), '') = '' or coalesce(btrim(p_name), '') = '' then
    raise exception 'Vendor id and name are required.' using errcode = '22023';
  end if;
  insert into public.vendors (id, "shopId", name, phone, email, notes)
  values (p_id, p_shop_id, btrim(p_name), nullif(btrim(coalesce(p_phone,'')), ''),
          nullif(btrim(coalesce(p_email,'')), ''), nullif(btrim(coalesce(p_notes,'')), ''))
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'vendorId', p_id);
  end if;
  return jsonb_build_object('status', 'applied', 'vendorId', p_id);
end $$;

create or replace function public.update_vendor(
  p_id text, p_shop_id uuid, p_name text,
  p_phone text default null, p_email text default null,
  p_notes text default null, p_is_active boolean default true
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit vendors.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'Vendor name is required.' using errcode = '22023';
  end if;
  update public.vendors
     set name = btrim(p_name),
         phone = nullif(btrim(coalesce(p_phone,'')), ''),
         email = nullif(btrim(coalesce(p_email,'')), ''),
         notes = nullif(btrim(coalesce(p_notes,'')), ''),
         "isActive" = coalesce(p_is_active, true),
         "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id;
  if not found then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  return jsonb_build_object('status', 'applied', 'vendorId', p_id);
end $$;

-- ---------------------------------------------------------------------
-- Create bill (simple or inventory). Cashier or admin.
-- p_items: [{"productId":"...","units":2,"unitPrice":1595}, ...]
-- For e-liquid, units = sealed bottles and unitPrice = price per bottle.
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
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_unit_price numeric; v_line numeric;
  v_liquid boolean; v_size numeric; v_stock_add numeric;
  v_before numeric; v_old_cost numeric; v_new_cost numeric;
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
    if v_total <= 0 or v_total <> trunc(v_total) then
      raise exception 'Inventory bill total must be a whole number of rupees above 0.'
        using errcode = '22023';
    end if;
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
      -- Weighted-average cost. E-liquid cost is tracked per ml + per bottle.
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

      insert into public.bill_items
        (id, "shopId", "billId", "productId", "productName", units, "unitPrice", "lineTotal")
      values (gen_random_uuid()::text, p_shop_id, p_bill_id, v_product.id,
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
        left('Purchase bill from ' || v_vendor_name, 200),
        left('Bill ' || p_bill_id || ': ' || v_units || ' unit(s) x Rs ' || v_unit_price, 1000),
        coalesce(v_actor_name, 'System'), coalesce(v_actor_name, 'System'),
        coalesce(v_actor_role, 'admin'),
        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        now(), v_uid::text);
    end loop;
  end if;

  return jsonb_build_object('status', 'applied', 'billId', p_bill_id, 'amount', v_total);
end $$;

-- ---------------------------------------------------------------------
-- Pay bill — ADMIN ONLY. Full or part payment.
-- ---------------------------------------------------------------------
create or replace function public.pay_bill(
  p_payment_id text, p_tx_id text, p_shop_id uuid, p_bill_id text,
  p_amount numeric, p_account_id text,
  p_payment_date timestamptz default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_bill public.bills%rowtype;
  v_acc public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text;
  v_date timestamptz := coalesce(p_payment_date, now());
  v_new_paid numeric; v_status text; v_vendor_name text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can pay bills.' using errcode = '42501';
  end if;
  if exists (select 1 from public.bill_payments where id = p_payment_id) then
    return jsonb_build_object('status', 'duplicate', 'paymentId', p_payment_id);
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount)
     or p_amount >= 1000000000000 then
    raise exception 'Payment amount must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;
  select * into v_bill from public.bills
   where id = p_bill_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Bill not found in this shop.' using errcode = '22023';
  end if;
  if v_bill.status = 'void' then
    raise exception 'This bill is void.' using errcode = '22023';
  end if;
  if p_amount > v_bill.amount - v_bill."amountPaid" then
    raise exception 'Payment is more than the bill balance (Rs %).',
      (v_bill.amount - v_bill."amountPaid") using errcode = '22023';
  end if;
  v_acc := private.finance_check_write_account(p_shop_id, p_account_id);
  perform 1 from public.finance_accounts where id = p_account_id for update;
  if v_date > now() + interval '10 minutes' then v_date := now(); end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  select name into v_vendor_name from public.vendors where id = v_bill."vendorId";

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", type, direction, amount,
    category, "paidTo", description, notes, "referenceId", "referenceType",
    "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
  values (
    p_tx_id, p_shop_id, v_acc."ownerShopId", p_account_id, 'expense', 'out', p_amount,
    v_bill.category, v_vendor_name,
    'Bill payment: ' || coalesce(nullif(btrim(v_bill.description), ''), v_bill.category),
    'Bill ' || p_bill_id, p_payment_id, 'expense',
    coalesce(v_actor_name, 'System'), coalesce(v_actor_role, 'admin'),
    v_uid::text, v_date, now(), now())
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'paymentId', p_payment_id);
  end if;

  insert into public.bill_payments (
    id, "shopId", "billId", "vendorId", amount, "paidFromAccountId",
    "financeTransactionId", "paymentDate", "actorName", "actorRole", "createdBy")
  values (p_payment_id, p_shop_id, p_bill_id, v_bill."vendorId", p_amount,
          p_account_id, p_tx_id, v_date,
          coalesce(v_actor_name, 'System'), coalesce(v_actor_role, 'admin'), v_uid::text);

  v_new_paid := v_bill."amountPaid" + p_amount;
  v_status := case when v_new_paid >= v_bill.amount then 'paid' else 'partly_paid' end;
  update public.bills
     set "amountPaid" = v_new_paid, status = v_status, "updatedAt" = now()
   where id = p_bill_id;

  return jsonb_build_object('status', 'applied', 'paymentId', p_payment_id,
                            'billStatus', v_status,
                            'balance', v_bill.amount - v_new_paid);
end $$;

-- ---------------------------------------------------------------------
-- Recurring bills
-- ---------------------------------------------------------------------
create or replace function public.create_recurring_bill(
  p_id text, p_shop_id uuid, p_vendor_id text, p_category text,
  p_description text, p_amount numeric, p_frequency text,
  p_due_day integer, p_next_due_date date
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Recurring amount must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;
  if p_frequency not in ('monthly', 'weekly') or p_next_due_date is null then
    raise exception 'Frequency must be monthly or weekly, with a next due date.'
      using errcode = '22023';
  end if;
  if not exists (select 1 from public.vendors
                  where id = p_vendor_id and "shopId" = p_shop_id and "isActive") then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  insert into public.recurring_bills (
    id, "shopId", "vendorId", category, description, amount, frequency,
    "dueDay", "nextDueDate", "createdBy")
  values (p_id, p_shop_id, p_vendor_id,
          coalesce(nullif(btrim(coalesce(p_category,'')), ''), 'Miscellaneous'),
          coalesce(p_description, ''), p_amount, p_frequency,
          p_due_day, p_next_due_date, auth.uid()::text)
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'recurringBillId', p_id);
  end if;
  return jsonb_build_object('status', 'applied', 'recurringBillId', p_id);
end $$;

-- Creates every due recurring bill up to today (Asia/Karachi), once per
-- template+period, and advances nextDueDate. Unpaid earlier bills stay
-- open, so the vendor payable keeps growing until paid.
create or replace function public.generate_due_bills(p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_tpl public.recurring_bills%rowtype;
  v_due date; v_period text; v_created integer := 0; v_guard integer;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  for v_tpl in
    select * from public.recurring_bills
     where "shopId" = p_shop_id and "isActive" and "nextDueDate" <= v_today
     order by "nextDueDate" for update
  loop
    v_due := v_tpl."nextDueDate";
    v_guard := 0;
    while v_due <= v_today and v_guard < 60 loop
      v_period := case when v_tpl.frequency = 'monthly'
                       then to_char(v_due, 'YYYY-MM')
                       else to_char(v_due, 'IYYY-"W"IW') end;
      insert into public.bills (
        id, "shopId", "vendorId", kind, category, description, amount,
        "billDate", "dueDate", status, "recurringTemplateId", "recurringPeriod",
        "actorName", "actorRole", "createdBy")
      values (
        'recurring-' || v_tpl.id || '-' || v_period, p_shop_id, v_tpl."vendorId",
        'expense', v_tpl.category, v_tpl.description, v_tpl.amount,
        (v_due::timestamp at time zone 'Asia/Karachi'), v_due, 'unpaid',
        v_tpl.id, v_period, 'System', 'admin', auth.uid()::text)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
      v_due := case when v_tpl.frequency = 'monthly'
                    then (v_due + interval '1 month')::date
                    else (v_due + interval '7 days')::date end;
      v_guard := v_guard + 1;
    end loop;
    update public.recurring_bills
       set "nextDueDate" = v_due, "updatedAt" = now()
     where id = v_tpl.id;
  end loop;
  return jsonb_build_object('status', 'applied', 'created', v_created);
end $$;

-- ---------------------------------------------------------------------
-- Paid expense with vendor: replace record_expense with an added
-- optional p_vendor_id (default null, so existing queued calls with
-- the old argument list still resolve to this function).
-- ---------------------------------------------------------------------
drop function if exists public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text);
create or replace function public.record_expense(
  p_expense_id text, p_tx_id text, p_shop_id uuid, p_category text,
  p_description text, p_amount numeric, p_expense_date timestamptz,
  p_account_id text, p_vendor_id text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text;
  v_exp_date timestamptz := coalesce(p_expense_date, now());
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount)
     or p_amount >= 1000000000000 then
    raise exception 'Expense amount must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;
  if p_vendor_id is not null and not exists (
       select 1 from public.vendors
        where id = p_vendor_id and "shopId" = p_shop_id) then
    raise exception 'Vendor not found in this shop.' using errcode = '22023';
  end if;
  if v_exp_date > now() + interval '10 minutes' then v_exp_date := now(); end if;
  v_acc := private.finance_check_write_account(p_shop_id, p_account_id);
  perform 1 from public.finance_accounts where id = p_account_id for update;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  insert into public.expenses (
    id, "shopId", category, description, amount, "expenseDate",
    "paidFromAccountId", "vendorId", "createdAtClient", "createdAt",
    "updatedAt", "actorName", "actorRole", "createdBy")
  values (
    p_expense_id, p_shop_id, p_category, p_description, p_amount, v_exp_date,
    p_account_id, p_vendor_id,
    to_char(v_exp_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(), now(), coalesce(v_actor_name, 'System'),
    coalesce(v_actor_role, 'admin'), v_uid::text)
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate', 'expenseId', p_expense_id);
  end if;

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", type, direction, amount,
    category, description, "referenceId", "referenceType",
    "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
  values (
    p_tx_id, p_shop_id, v_acc."ownerShopId", p_account_id, 'expense', 'out', p_amount,
    p_category,
    coalesce(nullif(btrim(coalesce(p_description, '')), ''),
             'Expense: ' || coalesce(p_category, 'General')),
    p_expense_id, 'expense', coalesce(v_actor_name, 'System'),
    coalesce(v_actor_role, 'admin'), v_uid::text, v_exp_date, now(), now())
  on conflict (id) do nothing;

  return jsonb_build_object('status', 'applied', 'expenseId', p_expense_id);
end $$;

revoke all on function public.create_vendor(text, uuid, text, text, text, text) from public, anon;
revoke all on function public.update_vendor(text, uuid, text, text, text, text, boolean) from public, anon;
revoke all on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb) from public, anon;
revoke all on function public.pay_bill(text, text, uuid, text, numeric, text, timestamptz) from public, anon;
revoke all on function public.create_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date) from public, anon;
revoke all on function public.generate_due_bills(uuid) from public, anon;
revoke all on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text) from public, anon;

grant execute on function public.create_vendor(text, uuid, text, text, text, text) to authenticated;
grant execute on function public.update_vendor(text, uuid, text, text, text, text, boolean) to authenticated;
grant execute on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb) to authenticated;
grant execute on function public.pay_bill(text, text, uuid, text, numeric, text, timestamptz) to authenticated;
grant execute on function public.create_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date) to authenticated;
grant execute on function public.generate_due_bills(uuid) to authenticated;
grant execute on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text) to authenticated;

commit;
