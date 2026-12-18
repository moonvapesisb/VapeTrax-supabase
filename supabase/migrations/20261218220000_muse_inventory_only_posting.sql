-- Created by Muse (Sheru) — Muse SQL 29: Inventory purchase posts to Inventory account only
-- Status: Not run yet.
-- =====================================================================
-- User report 18 Dec 2026: adding products on an Inventory Purchase
-- bill/expense also hit the expense Category selected above
-- (e.g. Miscellaneous), double-counting beside the Inventory asset.
--
-- Fix: every inventory entry point forces the stored category to
-- 'Inventory Purchase' whatever the client sends, so the amount
-- affects ONLY Inventory (stock/weighted-average cost) against vendor
-- payable / paid-from account / liability. No operating expense
-- category, P&L expense line or average-expense figure is hit.
-- Simple (non-inventory) bills/expenses keep their category as before.
--
-- Backfill (metadata only, no amount/account/stock change): existing
-- inventory bills, inventory purchase expenses and their finance
-- transactions get category 'Inventory Purchase'. This only relabels
-- rows that were already excluded from P&L by kind/expense_items; it
-- also removes them from category totals and Finance average expense,
-- where a Miscellaneous label was wrongly counted. Protected
-- allowance/waiver/reconciliation rows are not inventory purchases
-- and are untouched; guard flags are set only around this fixed
-- update and cleared immediately (same pattern as Muse SQL 23).
-- =====================================================================

begin;

-- Backfill first, so wrappers below start from clean labels.
select set_config('app.allowance_reversal', '1', true),
       set_config('app.reconciliation_reversal', '1', true),
       set_config('app.credit_waiver_reversal', '1', true);

update public.bills
   set category = 'Inventory Purchase', "updatedAt" = now()
 where kind = 'inventory'
   and coalesce(category, '') <> 'Inventory Purchase';

update public.expenses e
   set category = 'Inventory Purchase', "updatedAt" = now()
 where coalesce(e.category, '') <> 'Inventory Purchase'
   and exists (select 1 from public.expense_items i
                where i."expenseId" = e.id and i."shopId" = e."shopId");

-- Finance transactions of inventory purchase expenses (paid + edit
-- reversal/new legs) and of inventory bill payments.
update public.finance_transactions t
   set category = 'Inventory Purchase', "updatedAt" = now()
 where coalesce(t.category, '') <> 'Inventory Purchase'
   and (
     (t."referenceType" in ('expense', 'expenseReversal')
      and exists (select 1 from public.expense_items i
                   where i."expenseId" = t."referenceId"
                     and i."shopId" = t."shopId"))
     or exists (select 1 from public.bill_payments bp
                 join public.bills b on b.id = bp."billId"
                  and b."shopId" = bp."shopId" and b.kind = 'inventory'
                 where bp."financeTransactionId" = t.id)
   );

select set_config('app.allowance_reversal', '', true),
       set_config('app.reconciliation_reversal', '', true),
       set_config('app.credit_waiver_reversal', '', true);

-- ---------------------------------------------------------------------
-- Wrappers redefined from Muse SQL 23 with the category forced for
-- inventory. All permission/stock/account rules stay in the base RPCs.
-- ---------------------------------------------------------------------
create or replace function public.create_bill(
  p_bill_id text, p_shop_id uuid, p_vendor_id text,
  p_kind text, p_category text, p_description text,
  p_amount numeric, p_bill_date timestamptz, p_due_date date,
  p_items jsonb, p_expense_date date,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_expense date;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_result := public.create_bill(
    p_bill_id => p_bill_id, p_shop_id => p_shop_id,
    p_vendor_id => p_vendor_id, p_kind => p_kind,
    p_category => case when p_kind = 'inventory'
                       then 'Inventory Purchase' else p_category end, p_description => p_description,
    p_amount => p_amount, p_bill_date => p_bill_date,
    p_due_date => p_due_date, p_items => p_items);
  if v_result->>'status' = 'applied' then
    v_expense := coalesce(p_expense_date, p_service_period_end,
      (coalesce(p_bill_date, now()) at time zone 'Asia/Karachi')::date);
    update public.bills set
      "expenseDate" = v_expense,
      "servicePeriodStart" = coalesce(p_service_period_start,
        date_trunc('month', v_expense)::date),
      "servicePeriodEnd" = coalesce(p_service_period_end,
        (date_trunc('month', v_expense) + interval '1 month - 1 day')::date),
      "updatedAt" = now()
     where id = p_bill_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

create or replace function public.update_bill(
  p_bill_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text, p_amount numeric,
  p_bill_date timestamptz, p_due_date date, p_items jsonb,
  p_edit_id text, p_expense_date date,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_expense date; v_kind text;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  select kind into v_kind from public.bills
   where id = p_bill_id and "shopId" = p_shop_id;
  v_result := public.update_bill(
    p_bill_id => p_bill_id, p_shop_id => p_shop_id,
    p_vendor_id => p_vendor_id,
    p_category => case when v_kind = 'inventory'
                       then 'Inventory Purchase' else p_category end,
    p_description => p_description, p_amount => p_amount,
    p_bill_date => p_bill_date, p_due_date => p_due_date,
    p_items => p_items, p_edit_id => p_edit_id);
  if v_result->>'status' = 'applied' then
    select coalesce(p_expense_date, "expenseDate") into v_expense
      from public.bills where id = p_bill_id and "shopId" = p_shop_id;
    update public.bills set
      "expenseDate" = v_expense,
      "servicePeriodStart" = coalesce(p_service_period_start,
        "servicePeriodStart", date_trunc('month', v_expense)::date),
      "servicePeriodEnd" = coalesce(p_service_period_end,
        "servicePeriodEnd",
        (date_trunc('month', v_expense) + interval '1 month - 1 day')::date),
      "updatedAt" = now()
     where id = p_bill_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

create or replace function public.record_paid_inventory_expense(
  p_expense_id text, p_tx_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text, p_expense_date timestamptz,
  p_account_id text, p_items jsonb, p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_pay timestamptz;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_pay := coalesce(p_payment_date, p_expense_date, now());
  v_result := public.record_paid_inventory_expense(
    p_expense_id => p_expense_id, p_tx_id => p_tx_id,
    p_shop_id => p_shop_id, p_vendor_id => p_vendor_id,
    p_category => 'Inventory Purchase', p_description => p_description,
    p_expense_date => v_pay, p_account_id => p_account_id,
    p_items => p_items);
  if v_result->>'status' = 'applied' then
    update public.expenses set
      "expenseDate" = coalesce(p_expense_date, v_pay),
      "paymentDate" = v_pay,
      "servicePeriodStart" = coalesce(p_service_period_start,
        date_trunc('month',
          (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)::date),
      "servicePeriodEnd" = coalesce(p_service_period_end,
        (date_trunc('month',
          (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)
         + interval '1 month - 1 day')::date),
      "updatedAt" = now()
     where id = p_expense_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

create or replace function public.update_paid_inventory_expense(
  p_expense_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text, p_expense_date timestamptz,
  p_account_id text, p_items jsonb, p_edit_id text,
  p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.expenses%rowtype; v_result jsonb;
  v_pay timestamptz; v_target text; v_new_total numeric;
  v_actor_name text; v_actor_role text; v_owner uuid;
  v_vendor_name text;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  select * into v_old from public.expenses
   where id = p_expense_id and "shopId" = p_shop_id;
  v_pay := coalesce(p_payment_date, v_old."paymentDate",
                    v_old."expenseDate", p_expense_date, now());
  v_result := public.update_paid_inventory_expense(
    p_expense_id => p_expense_id, p_shop_id => p_shop_id,
    p_vendor_id => p_vendor_id, p_category => 'Inventory Purchase',
    p_description => p_description, p_expense_date => v_pay,
    p_account_id => p_account_id, p_items => p_items,
    p_edit_id => p_edit_id);
  if v_result->>'status' <> 'applied' then return v_result; end if;
  v_new_total := (v_result->>'amount')::numeric;
  update public.expenses set
    "expenseDate" = coalesce(p_expense_date, v_pay),
    "paymentDate" = case when "paidFromAccountId" is not null
                              or "liabilityChargeId" is not null
                         then v_pay else p_payment_date end,
    "servicePeriodStart" = coalesce(p_service_period_start,
      "servicePeriodStart",
      date_trunc('month',
        (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)::date),
    "servicePeriodEnd" = coalesce(p_service_period_end,
      "servicePeriodEnd",
      (date_trunc('month',
        (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)
       + interval '1 month - 1 day')::date),
    "updatedAt" = now()
   where id = p_expense_id and "shopId" = p_shop_id
   returning "paidFromAccountId" into v_target;
  if v_old.id is not null and v_target is not null
     and v_old."paidFromAccountId" = v_target
     and v_old.amount = v_new_total
     and coalesce(v_old."paymentDate", v_old."expenseDate")
         is distinct from v_pay then
    select "ownerShopId" into v_owner from public.finance_accounts
     where id = v_target;
    select name into v_vendor_name from public.vendors
     where id = p_vendor_id;
    select username, role into v_actor_name, v_actor_role
      from public.profiles where id = auth.uid();
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, "paidTo", description, notes,
      "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt")
    values (
      'edit-rev:' || coalesce(nullif(btrim(coalesce(p_edit_id, '')), ''),
                              gen_random_uuid()::text),
      p_shop_id, v_owner, v_target, 'expenseReversal', 'in', v_old.amount,
      v_old.category, v_vendor_name,
      'Inventory expense edited (reversed): '
        || coalesce(v_old.description, v_old.category, ''),
      'Paid inventory expense ' || p_expense_id,
      p_expense_id, 'expenseReversal',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      auth.uid()::text, now(), now(), now())
    on conflict (id) do nothing;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, "paidTo", description, notes,
      "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt")
    values (
      'edit-new:' || coalesce(nullif(btrim(coalesce(p_edit_id, '')), ''),
                              gen_random_uuid()::text),
      p_shop_id, v_owner, v_target, 'expense', 'out', v_new_total,
      'Inventory Purchase',
      v_vendor_name,
      coalesce(nullif(btrim(coalesce(p_description, '')), ''),
               'Inventory purchase from ' || coalesce(v_vendor_name, 'vendor')),
      'Paid inventory expense ' || p_expense_id || ' (edited)',
      p_expense_id, 'expense',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      auth.uid()::text, v_pay, now(), now())
    on conflict (id) do nothing;
  end if;
  return v_result;
end $$;

create or replace function public.record_inventory_expense_via_liability(
  p_expense_id text, p_shop_id uuid, p_vendor_id text,
  p_category text, p_description text, p_expense_date timestamptz,
  p_items jsonb, p_source_type text, p_source_id text,
  p_source_label text, p_reference text, p_note text,
  p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_pay timestamptz;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_pay := coalesce(p_payment_date, p_expense_date, now());
  v_result := public.record_inventory_expense_via_liability(
    p_expense_id => p_expense_id, p_shop_id => p_shop_id,
    p_vendor_id => p_vendor_id, p_category => 'Inventory Purchase',
    p_description => p_description, p_expense_date => v_pay,
    p_items => p_items, p_source_type => p_source_type,
    p_source_id => p_source_id, p_source_label => p_source_label,
    p_reference => p_reference, p_note => p_note);
  if v_result->>'status' = 'applied' then
    update public.expenses set
      "expenseDate" = coalesce(p_expense_date, v_pay),
      "paymentDate" = v_pay,
      "servicePeriodStart" = coalesce(p_service_period_start,
        date_trunc('month',
          (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)::date),
      "servicePeriodEnd" = coalesce(p_service_period_end,
        (date_trunc('month',
          (coalesce(p_expense_date, v_pay) at time zone 'Asia/Karachi')::date)
         + interval '1 month - 1 day')::date),
      "updatedAt" = now()
     where id = p_expense_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

revoke all on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb, date, date, date) from public, anon;
revoke all on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text, date, date, date) from public, anon;
revoke all on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb, timestamptz, date, date) from public, anon;
revoke all on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text, timestamptz, date, date) from public, anon;
revoke all on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text, timestamptz, date, date) from public, anon;
grant execute on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb, date, date, date) to authenticated;
grant execute on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text, date, date, date) to authenticated;
grant execute on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb, timestamptz, date, date) to authenticated;
grant execute on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text, timestamptz, date, date) to authenticated;
grant execute on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text, timestamptz, date, date) to authenticated;

notify pgrst, 'reload schema';

commit;
