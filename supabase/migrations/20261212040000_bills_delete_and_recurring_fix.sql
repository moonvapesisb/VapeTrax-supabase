-- Created by Muse (Sheru) — Muse SQL 4: Bills delete + recurring fix
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212040000_bills_delete_and_recurring_fix.sql
-- Bills delete options + recurring generation fix.
-- Apply AFTER 20261212010000, 20261212020000, 20261212030000
-- (those three are already live; this file is additive and does not
-- edit them).
--
-- User rules (12 Dec 2026):
--   * Everything added must be deletable: bills, recurring templates,
--     vendors, bill payments (reverse), inventory expenses.
--   * Delete is ADMIN ONLY where money/stock is affected, with a
--     clear block reason when delete would break ledger/stock.
--   * Recurring bills/expenses become an UNPAID bill when due so the
--     admin can pay them; they never auto-post as a paid expense.
--
-- Semantics:
--   * delete_bill: unpaid only. Paid/partly-paid bills cannot be
--     deleted (payment + account history exist) — reverse the
--     payment first, then delete. Inventory bill stock is reversed;
--     if the stock has already been sold/opened, delete is blocked
--     with the product name. Vendor payable is computed from bills,
--     so deleting removes it. A deleted recurring-generated bill is
--     NOT recreated (the template date has already advanced).
--   * delete_recurring_bill: template only; bills already generated
--     stay and stay payable. Admin only.
--   * set_recurring_bill_active: pause/resume. Resuming generates
--     every missed period on next Bills & Expense load (catch-up).
--   * delete_vendor: only when nothing references the vendor;
--     otherwise blocked with counts — deactivate instead.
--   * reverse_bill_payment: marks the payment reversed (row kept for
--     audit), refunds the paid-from account with an expenseReversal
--     finance transaction, recomputes bill paid/status from the
--     remaining payments. Idempotent.
--   * delete_expense (replaced, same signature): inventory purchase
--     expenses now reverse stock/bottles/cost before deleting, or
--     block with the product name. Previously the expense row was
--     deleted and stock silently stayed — that corruption is fixed.
--   * generate_due_bills (replaced, same signature): monthly advance
--     now respects dueDay (clamped to month end) instead of drifting
--     (31 Jan -> 28 Feb -> 28 Mar). Missed periods each generate
--     their own unpaid bill; unpaid earlier bills stay in the vendor
--     ledger. One bill per template+period, reload-safe.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.bills') is null or to_regclass('public.vendors') is null
     or to_regclass('public.expense_items') is null then
    raise exception 'apply the Bills migrations 20261212010000 to 20261212030000 first';
  end if;
  if to_regprocedure('private.legacy_is_shop_admin(uuid)') is null then
    raise exception 'apply earlier security migrations first';
  end if;
end $$;

-- Audit marker for reversed bill payments (row is kept, not deleted).
alter table public.bill_payments
  add column if not exists "reversedAt" timestamptz;

-- ---------------------------------------------------------------------
-- Shared stock reversal for inventory bill/expense items.
-- p_items: [{"productId","productName","units","lineTotal"}, ...]
-- already aggregated per product by the caller.
-- Blocks (raises, whole transaction rolls back) when the stock that
-- the purchase added is no longer there: quantity sold, or e-liquid
-- sealed bottles opened/sold. Weighted-average cost is reversed as
-- (stock*avgCost - removedValue) / remainingStock, clamped at 0;
-- when nothing remains the last cost is kept for the next purchase.
-- ---------------------------------------------------------------------
create or replace function private.reverse_inventory_items(
  p_shop_id uuid, p_items jsonb, p_reason text, p_notes_prefix text
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text; v_actor_role text;
  v_item jsonb; v_product public.products%rowtype;
  v_units numeric; v_line_total numeric;
  v_liquid boolean; v_size numeric; v_stock_remove numeric;
  v_before numeric; v_after numeric;
  v_cur_cost numeric; v_new_cost numeric; v_closed_count integer;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    return;
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  -- Lock products in id order, same as create_bill / sales.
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
      raise exception 'Cannot delete: product "%" is no longer in this shop, so its stock cannot be reversed.',
        coalesce(nullif(v_item->>'productName', ''), 'unknown') using errcode = '22023';
    end if;
    v_liquid := lower(btrim(coalesce(v_product.category, ''))) = 'e-liquid';
    v_size := case when v_liquid
                   then nullif(regexp_replace(coalesce(v_product."bottleSize", ''), '[^0-9.]', '', 'g'), '')::numeric
              end;
    if v_liquid and (v_size is null or v_size <= 0) then
      raise exception 'Cannot delete: e-liquid product "%" has no bottle size. Fix it in Products first.',
        v_product.name using errcode = '22023';
    end if;
    v_stock_remove := case when v_liquid then v_units * v_size else v_units end;
    v_before := coalesce(v_product."stockQuantity", 0);
    if v_before < v_stock_remove then
      raise exception 'Cannot delete: only % of "%" is left in stock, but this purchase added %. The stock has already been sold or used.',
        trim(to_char(v_before, 'FM999999990.###')), v_product.name,
        trim(to_char(v_stock_remove, 'FM999999990.###')) using errcode = '22023';
    end if;
    if v_liquid then
      -- The purchase added sealed bottles; those exact bottles may be
      -- gone even when total ml is enough (refills). Require enough
      -- untouched closed full bottles to remove.
      select count(*) into v_closed_count from public.bottles
       where "productId" = v_product.id and "shopId" = p_shop_id
         and status = 'closed' and coalesce("remainingMl", 0) >= v_size;
      if v_closed_count < v_units then
        raise exception 'Cannot delete: only % sealed bottle(s) of "%" are left, but this purchase added %. A bottle has already been opened or sold.',
          v_closed_count, v_product.name, trim(to_char(v_units, 'FM999999990.###'))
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
-- Delete bill — ADMIN ONLY, unpaid only.
-- ---------------------------------------------------------------------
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
             'units', agg.units, 'lineTotal', agg."lineTotal")), '[]'::jsonb)
      into v_items
      from (select "productId", max("productName") as "productName",
                   sum(units) as units, sum("lineTotal") as "lineTotal"
              from public.bill_items where "billId" = p_bill_id
             group by "productId") agg;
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

-- ---------------------------------------------------------------------
-- Delete / pause recurring template — ADMIN ONLY.
-- Generated bills are kept; their template link is cleared.
-- ---------------------------------------------------------------------
create or replace function public.delete_recurring_bill(p_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_tpl public.recurring_bills%rowtype;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete recurring bills.' using errcode = '42501';
  end if;
  select * into v_tpl from public.recurring_bills
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'recurringBillId', p_id);
  end if;
  update public.bills set "recurringTemplateId" = null
   where "recurringTemplateId" = p_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('recurring_bills', v_tpl.id, p_shop_id, to_jsonb(v_tpl), auth.uid(),
          private.client_build(), 'recurring bill delete');
  delete from public.recurring_bills where id = p_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'recurringBillId', p_id);
end $$;

create or replace function public.set_recurring_bill_active(
  p_id text, p_shop_id uuid, p_is_active boolean
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can pause or resume recurring bills.'
      using errcode = '42501';
  end if;
  update public.recurring_bills
     set "isActive" = coalesce(p_is_active, true), "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id;
  if not found then
    return jsonb_build_object('status', 'not_found', 'recurringBillId', p_id);
  end if;
  return jsonb_build_object('status', 'applied', 'recurringBillId', p_id,
                            'isActive', coalesce(p_is_active, true));
end $$;

-- ---------------------------------------------------------------------
-- Delete vendor — ADMIN ONLY, only when unused.
-- ---------------------------------------------------------------------
create or replace function public.delete_vendor(p_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_vendor public.vendors%rowtype;
  v_bills integer; v_payments integer; v_expenses integer; v_recurring integer;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete vendors.' using errcode = '42501';
  end if;
  select * into v_vendor from public.vendors
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'vendorId', p_id);
  end if;
  select count(*) into v_bills from public.bills where "vendorId" = p_id;
  select count(*) into v_payments from public.bill_payments where "vendorId" = p_id;
  select count(*) into v_expenses from public.expenses where "vendorId" = p_id;
  select count(*) into v_recurring from public.recurring_bills where "vendorId" = p_id;
  if v_bills + v_payments + v_expenses + v_recurring > 0 then
    raise exception 'This vendor cannot be deleted because records exist for it (% bill(s), % payment(s), % expense(s), % recurring bill(s)). Deactivate the vendor instead so history stays correct.',
      v_bills, v_payments, v_expenses, v_recurring using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('vendors', v_vendor.id, p_shop_id, to_jsonb(v_vendor), auth.uid(),
          private.client_build(), 'vendor delete');
  delete from public.vendors where id = p_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'vendorId', p_id);
end $$;

-- ---------------------------------------------------------------------
-- Reverse a bill payment — ADMIN ONLY. Payment row is kept and
-- marked reversed; the account is refunded with a reversal finance
-- transaction (history is never silently deleted); the bill balance
-- and status are recomputed from the remaining payments.
-- ---------------------------------------------------------------------
create or replace function public.reverse_bill_payment(
  p_payment_id text, p_shop_id uuid, p_rev_tx_id text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_pay public.bill_payments%rowtype;
  v_bill public.bills%rowtype;
  v_acc public.finance_accounts%rowtype;
  v_actor_name text; v_actor_role text; v_vendor_name text;
  v_new_paid numeric; v_status text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can reverse bill payments.' using errcode = '42501';
  end if;
  select * into v_pay from public.bill_payments
   where id = p_payment_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'paymentId', p_payment_id);
  end if;
  if v_pay."reversedAt" is not null then
    return jsonb_build_object('status', 'duplicate', 'paymentId', p_payment_id);
  end if;
  select * into v_bill from public.bills
   where id = v_pay."billId" and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Bill for this payment was not found in this shop.' using errcode = '22023';
  end if;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  select name into v_vendor_name from public.vendors where id = v_pay."vendorId";

  update public.bill_payments set "reversedAt" = now() where id = p_payment_id;

  if v_pay."paidFromAccountId" is not null then
    select * into v_acc from public.finance_accounts
     where id = v_pay."paidFromAccountId" for update;
    if found then
      insert into public.finance_transactions (
        id, "shopId", "ownerShopId", "accountId", type, direction, amount,
        category, "paidTo", description, notes, "referenceId", "referenceType",
        "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
      values (
        coalesce(nullif(btrim(coalesce(p_rev_tx_id, '')), ''), 'rev:billpay:' || v_pay.id),
        p_shop_id, v_acc."ownerShopId", v_pay."paidFromAccountId",
        'expenseReversal', 'in', v_pay.amount,
        v_bill.category, v_vendor_name,
        'Bill payment reversed: ' || coalesce(nullif(btrim(v_bill.description), ''), v_bill.category),
        'Bill ' || v_bill.id, v_pay.id, 'expenseReversal',
        coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
        v_uid::text, now(), now(), now())
      on conflict (id) do nothing;
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_new_paid from public.bill_payments
   where "billId" = v_bill.id and "reversedAt" is null;
  v_status := case when v_new_paid <= 0 then 'unpaid'
                   when v_new_paid >= v_bill.amount then 'paid'
                   else 'partly_paid' end;
  update public.bills
     set "amountPaid" = v_new_paid, status = v_status, "updatedAt" = now()
   where id = v_bill.id;

  return jsonb_build_object('status', 'applied', 'paymentId', p_payment_id,
                            'billStatus', v_status,
                            'balance', v_bill.amount - v_new_paid);
end $$;

-- ---------------------------------------------------------------------
-- delete_expense replaced (same signature): inventory purchase
-- expenses reverse stock first, or block. Simple expenses behave
-- exactly as before (row archived, account refunded by reversal tx).
-- ---------------------------------------------------------------------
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
           'units', agg.units, 'lineTotal', agg."lineTotal")), '[]'::jsonb)
    into v_items
    from (select "productId", max("productName") as "productName",
                 sum(units) as units, sum("lineTotal") as "lineTotal"
            from public.expense_items where "expenseId" = p_expense_id
           group by "productId") agg;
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

-- ---------------------------------------------------------------------
-- generate_due_bills replaced (same signature): monthly advance
-- respects dueDay clamped to month end; every missed period becomes
-- its own unpaid bill; one bill per template+period.
-- ---------------------------------------------------------------------
create or replace function public.generate_due_bills(p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_tpl public.recurring_bills%rowtype;
  v_due date; v_next date; v_period text;
  v_created integer := 0; v_guard integer;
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
    while v_due <= v_today and v_guard < 120 loop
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
      if v_tpl.frequency = 'monthly' then
        -- Same dueDay next month, clamped to that month's last day.
        v_next := (date_trunc('month', v_due) + interval '1 month')::date;
        v_due := v_next + (least(coalesce(v_tpl."dueDay", extract(day from v_due)::integer),
                                 extract(day from (v_next + interval '1 month - 1 day'))::integer) - 1);
      else
        v_due := (v_due + interval '7 days')::date;
      end if;
      v_guard := v_guard + 1;
    end loop;
    update public.recurring_bills
       set "nextDueDate" = v_due, "updatedAt" = now()
     where id = v_tpl.id;
  end loop;
  return jsonb_build_object('status', 'applied', 'created', v_created);
end $$;

revoke all on function public.delete_bill(text, uuid) from public, anon;
revoke all on function public.delete_recurring_bill(text, uuid) from public, anon;
revoke all on function public.set_recurring_bill_active(text, uuid, boolean) from public, anon;
revoke all on function public.delete_vendor(text, uuid) from public, anon;
revoke all on function public.reverse_bill_payment(text, uuid, text) from public, anon;
revoke all on function private.reverse_inventory_items(uuid, jsonb, text, text) from public, anon, authenticated;

grant execute on function public.delete_bill(text, uuid) to authenticated;
grant execute on function public.delete_recurring_bill(text, uuid) to authenticated;
grant execute on function public.set_recurring_bill_active(text, uuid, boolean) to authenticated;
grant execute on function public.delete_vendor(text, uuid) to authenticated;
grant execute on function public.reverse_bill_payment(text, uuid, text) to authenticated;

commit;
