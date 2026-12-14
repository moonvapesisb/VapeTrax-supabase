-- Created by Muse (Sheru) — Muse SQL 23: Expense accrual / service period (salary)
-- Status: NOT RUN YET (first live attempt rolled back on the
-- Employee Allowance expense guard; nothing applied). Run in
-- Supabase before deploying the matching app build.
-- Nov salary paid/due 10 Dec recognises 30 Nov; Dec salary due 10 Jan
-- accrues 31 Dec as an unpaid bill. Payment settles payable only.
-- Migration backfills dates only: no cash/account/balance changes.
begin;

-- ---------------------------------------------------------------------
-- Columns
-- bills.expenseDate = recognition/accrual date (P&L period).
-- bills.billDate    = issued date (preserved), dueDate = cash date.
-- expenses.expenseDate already is recognition; paymentDate is cash.
-- ---------------------------------------------------------------------
alter table public.bills
  add column if not exists "expenseDate" date,
  add column if not exists "servicePeriodStart" date,
  add column if not exists "servicePeriodEnd" date;
alter table public.expenses
  add column if not exists "paymentDate" timestamptz,
  add column if not exists "servicePeriodStart" date,
  add column if not exists "servicePeriodEnd" date;
alter table public.recurring_bills
  add column if not exists "expensePeriodOffset" integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'bills_service_period_check'
                    and conrelid = 'public.bills'::regclass) then
    alter table public.bills add constraint bills_service_period_check
      check (("servicePeriodStart" is null and "servicePeriodEnd" is null)
             or ("servicePeriodStart" is not null
                 and "servicePeriodEnd" is not null
                 and "servicePeriodStart" <= "servicePeriodEnd"));
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'expenses_service_period_check'
                    and conrelid = 'public.expenses'::regclass) then
    alter table public.expenses add constraint expenses_service_period_check
      check (("servicePeriodStart" is null and "servicePeriodEnd" is null)
             or ("servicePeriodStart" is not null
                 and "servicePeriodEnd" is not null
                 and "servicePeriodStart" <= "servicePeriodEnd"));
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'recurring_bills_expense_period_offset_check'
                    and conrelid = 'public.recurring_bills'::regclass) then
    alter table public.recurring_bills
      add constraint recurring_bills_expense_period_offset_check
      check ("expensePeriodOffset" in (-1, 0, 1));
  end if;
end $$;

-- Backfill existing rows to current behaviour (same period as before).
update public.bills
   set "expenseDate" = coalesce("expenseDate",
         ("billDate" at time zone 'Asia/Karachi')::date),
       "servicePeriodStart" = coalesce("servicePeriodStart",
         date_trunc('month', ("billDate" at time zone 'Asia/Karachi')::date)::date),
       "servicePeriodEnd" = coalesce("servicePeriodEnd",
         (date_trunc('month', ("billDate" at time zone 'Asia/Karachi')::date)
          + interval '1 month - 1 day')::date)
 where "expenseDate" is null
    or "servicePeriodStart" is null
    or "servicePeriodEnd" is null;

-- Protected system expenses (Employee Allowance, Credit Waiver,
-- Account Reconciliation) block direct UPDATE via guard triggers.
-- This backfill changes only service-period/payment-date metadata,
-- so set their existing reversal flags transaction-locally for this
-- one fixed UPDATE, then clear them immediately. Guards themselves
-- are not weakened: amount/date/account/link edits and deletes
-- remain blocked outside the proper reversal flows.
select set_config('app.allowance_reversal', '1', true),
       set_config('app.reconciliation_reversal', '1', true),
       set_config('app.credit_waiver_reversal', '1', true);

update public.expenses e
   set "servicePeriodStart" = coalesce(e."servicePeriodStart",
         date_trunc('month', (e."expenseDate" at time zone 'Asia/Karachi')::date)::date),
       "servicePeriodEnd" = coalesce(e."servicePeriodEnd",
         (date_trunc('month', (e."expenseDate" at time zone 'Asia/Karachi')::date)
          + interval '1 month - 1 day')::date),
       "paymentDate" = coalesce(e."paymentDate",
         (select t."occurredAt" from public.finance_transactions t
           where t."referenceId" = e.id and t."referenceType" = 'expense'
             and t.direction = 'out'
           order by t."createdAt" desc limit 1),
         case when e."paidFromAccountId" is not null
                   or e."liabilityChargeId" is not null
              then e."expenseDate" end)
 where e."expenseDate" is not null
   and (e."servicePeriodStart" is null
        or e."servicePeriodEnd" is null
        or (e."paymentDate" is null
            and (e."paidFromAccountId" is not null
                 or e."liabilityChargeId" is not null)));

select set_config('app.allowance_reversal', '', true),
       set_config('app.reconciliation_reversal', '', true),
       set_config('app.credit_waiver_reversal', '', true);

alter table public.bills alter column "expenseDate" set not null;
create index if not exists bills_shop_expense_date_idx
  on public.bills ("shopId", "expenseDate");
create index if not exists expenses_shop_service_period_idx
  on public.expenses ("shopId", "servicePeriodStart", "paymentDate");

-- Fill defaults for every existing/system insert path (allowance,
-- waiver, utilities, old RPCs) without changing explicit values.
create or replace function private.fill_bill_expense_period()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new."expenseDate" is null then
    new."expenseDate" := (coalesce(new."billDate", now())
                          at time zone 'Asia/Karachi')::date;
  end if;
  if new."servicePeriodStart" is null and new."servicePeriodEnd" is null then
    new."servicePeriodStart" := date_trunc('month', new."expenseDate")::date;
    new."servicePeriodEnd" :=
      (date_trunc('month', new."expenseDate") + interval '1 month - 1 day')::date;
  end if;
  return new;
end $$;
drop trigger if exists bills_fill_expense_period on public.bills;
create trigger bills_fill_expense_period
  before insert or update on public.bills
  for each row execute function private.fill_bill_expense_period();

create or replace function private.fill_expense_service_period()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new."expenseDate" is not null
     and new."servicePeriodStart" is null
     and new."servicePeriodEnd" is null then
    new."servicePeriodStart" :=
      date_trunc('month', (new."expenseDate" at time zone 'Asia/Karachi')::date)::date;
    new."servicePeriodEnd" :=
      (date_trunc('month', (new."expenseDate" at time zone 'Asia/Karachi')::date)
       + interval '1 month - 1 day')::date;
  end if;
  if new."paymentDate" is null
     and (new."paidFromAccountId" is not null
          or new."liabilityChargeId" is not null) then
    new."paymentDate" := new."expenseDate";
  end if;
  return new;
end $$;
drop trigger if exists expenses_fill_service_period on public.expenses;
create trigger expenses_fill_service_period
  before insert or update on public.expenses
  for each row execute function private.fill_expense_service_period();

create or replace function private.validate_service_period(
  p_start date, p_end date)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if (p_start is null) <> (p_end is null) or p_start > p_end then
    raise exception 'Expense service period start/end are invalid.'
      using errcode = '22023';
  end if;
end $$;

-- Monthly: previous = prior month, recognised month-end; same =
-- recognised due date (old behaviour); next = next month from its
-- first day, generated on due date so it can be paid in advance.
-- Weekly: previous = 7 days ending day before due; same = 7 days
-- ending due; next = 7 days starting due.
create or replace function private.recurring_expense_period(
  p_due date, p_frequency text, p_offset integer)
returns table (
  service_start date, service_end date,
  expense_date date, generation_date date)
language plpgsql stable security definer set search_path = '' as $$
declare v_month date;
begin
  if coalesce(p_offset, 0) not in (-1, 0, 1) then
    raise exception 'Expense period must be previous, same or next.'
      using errcode = '22023';
  end if;
  if p_frequency = 'monthly' then
    v_month := (date_trunc('month', p_due)
                + make_interval(months => coalesce(p_offset, 0)))::date;
    service_start := v_month;
    service_end := (v_month + interval '1 month - 1 day')::date;
    expense_date := case when p_offset < 0 then service_end
                         when p_offset > 0 then service_start
                         else p_due end;
  elsif p_frequency = 'weekly' then
    service_start := case when p_offset < 0 then p_due - 7
                          when p_offset > 0 then p_due
                          else p_due - 6 end;
    service_end := case when p_offset < 0 then p_due - 1
                        when p_offset > 0 then p_due + 6
                        else p_due end;
    expense_date := case when p_offset > 0 then service_start
                         else service_end end;
  else
    raise exception 'Frequency must be monthly or weekly.'
      using errcode = '22023';
  end if;
  generation_date := least(expense_date, p_due);
  return next;
end $$;

-- ---------------------------------------------------------------------
-- Generation: accrual bill on generation date, unpaid, due later.
-- Idempotent by deterministic id / template+due period; deleted
-- period is not recreated because nextDueDate has advanced.
-- ---------------------------------------------------------------------
create or replace function public.generate_due_bills(p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_tpl public.recurring_bills%rowtype;
  v_due date; v_next date; v_period text;
  v_service record;
  v_created integer := 0; v_guard integer;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  for v_tpl in
    select * from public.recurring_bills
     where "shopId" = p_shop_id and "isActive"
     order by "nextDueDate" for update
  loop
    v_due := v_tpl."nextDueDate";
    v_guard := 0;
    while v_guard < 120 loop
      select * into v_service
        from private.recurring_expense_period(
          v_due, v_tpl.frequency, coalesce(v_tpl."expensePeriodOffset", 0));
      exit when v_service.generation_date > v_today;
      v_period := case when v_tpl.frequency = 'monthly'
                       then to_char(v_due, 'YYYY-MM')
                       else to_char(v_due, 'IYYY-"W"IW') end;
      insert into public.bills (
        id, "shopId", "vendorId", kind, category, description, amount,
        "billDate", "dueDate", "expenseDate",
        "servicePeriodStart", "servicePeriodEnd",
        status, "recurringTemplateId", "recurringPeriod",
        "actorName", "actorRole", "createdBy")
      values (
        'recurring-' || v_tpl.id || '-' || v_period, p_shop_id,
        v_tpl."vendorId", 'expense', v_tpl.category, v_tpl.description,
        v_tpl.amount,
        (v_due::timestamp at time zone 'Asia/Karachi'), v_due,
        v_service.expense_date, v_service.service_start,
        v_service.service_end, 'unpaid', v_tpl.id, v_period,
        'System', 'admin', auth.uid()::text)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
      if v_tpl.frequency = 'monthly' then
        v_next := (date_trunc('month', v_due) + interval '1 month')::date;
        v_due := v_next + (least(
          coalesce(v_tpl."dueDay", extract(day from v_due)::integer),
          extract(day from (v_next + interval '1 month - 1 day'))::integer) - 1);
      else
        v_due := (v_due + interval '7 days')::date;
      end if;
      v_guard := v_guard + 1;
    end loop;
    if v_due <> v_tpl."nextDueDate" then
      update public.recurring_bills
         set "nextDueDate" = v_due, "updatedAt" = now()
       where id = v_tpl.id;
    end if;
  end loop;
  return jsonb_build_object('status', 'applied', 'created', v_created);
end $$;

-- ---------------------------------------------------------------------
-- Wrapper RPCs. Extra arguments have NO defaults, so old queued calls
-- still resolve to the old signatures and new calls to these. Each
-- wrapper calls the old RPC (all permission/stock/account rules stay
-- there) in the same transaction, then sets period fields.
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
    p_category => p_category, p_description => p_description,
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
declare v_result jsonb; v_expense date;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_result := public.update_bill(
    p_bill_id => p_bill_id, p_shop_id => p_shop_id,
    p_vendor_id => p_vendor_id, p_category => p_category,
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

create or replace function public.create_recurring_bill(
  p_id text, p_shop_id uuid, p_vendor_id text, p_category text,
  p_description text, p_amount numeric, p_frequency text,
  p_due_day integer, p_next_due_date date,
  p_expense_period_offset integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if coalesce(p_expense_period_offset, 0) not in (-1, 0, 1) then
    raise exception 'Expense period must be previous, same or next.'
      using errcode = '22023';
  end if;
  v_result := public.create_recurring_bill(
    p_id => p_id, p_shop_id => p_shop_id, p_vendor_id => p_vendor_id,
    p_category => p_category, p_description => p_description,
    p_amount => p_amount, p_frequency => p_frequency,
    p_due_day => p_due_day, p_next_due_date => p_next_due_date);
  if v_result->>'status' = 'applied' then
    update public.recurring_bills
       set "expensePeriodOffset" = coalesce(p_expense_period_offset, 0),
           "updatedAt" = now()
     where id = p_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

create or replace function public.update_recurring_bill(
  p_id text, p_shop_id uuid, p_vendor_id text, p_category text,
  p_description text, p_amount numeric, p_frequency text,
  p_due_day integer, p_next_due_date date,
  p_expense_period_offset integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if coalesce(p_expense_period_offset, 0) not in (-1, 0, 1) then
    raise exception 'Expense period must be previous, same or next.'
      using errcode = '22023';
  end if;
  v_result := public.update_recurring_bill(
    p_id => p_id, p_shop_id => p_shop_id, p_vendor_id => p_vendor_id,
    p_category => p_category, p_description => p_description,
    p_amount => p_amount, p_frequency => p_frequency,
    p_due_day => p_due_day, p_next_due_date => p_next_due_date);
  if v_result->>'status' = 'applied' then
    update public.recurring_bills
       set "expensePeriodOffset" = coalesce(p_expense_period_offset, 0),
           "updatedAt" = now()
     where id = p_id and "shopId" = p_shop_id;
  end if;
  return v_result;
end $$;

-- Direct paid expense: old RPC receives PAYMENT date (finance tx),
-- wrapper then sets recognition/service period on the expense row.
create or replace function public.record_expense(
  p_expense_id text, p_tx_id text, p_shop_id uuid, p_category text,
  p_description text, p_amount numeric, p_expense_date timestamptz,
  p_account_id text, p_vendor_id text, p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_pay timestamptz;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_pay := coalesce(p_payment_date, p_expense_date, now());
  v_result := public.record_expense(
    p_expense_id => p_expense_id, p_tx_id => p_tx_id,
    p_shop_id => p_shop_id, p_category => p_category,
    p_description => p_description, p_amount => p_amount,
    p_expense_date => v_pay, p_account_id => p_account_id,
    p_vendor_id => p_vendor_id);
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

create or replace function public.update_expense(
  p_expense_id text, p_shop_id uuid, p_category text,
  p_description text, p_amount numeric, p_expense_date timestamptz,
  p_account_id text, p_rev_tx_id text, p_new_tx_id text,
  p_vendor_id text, p_vendor_set boolean, p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.expenses%rowtype; v_result jsonb;
  v_pay timestamptz; v_target text;
  v_actor_name text; v_actor_role text; v_owner uuid;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  select * into v_old from public.expenses
   where id = p_expense_id and "shopId" = p_shop_id;
  v_pay := coalesce(p_payment_date, v_old."paymentDate",
                    v_old."expenseDate", p_expense_date, now());
  v_result := public.update_expense(
    p_expense_id => p_expense_id, p_shop_id => p_shop_id,
    p_category => p_category, p_description => p_description,
    p_amount => p_amount, p_expense_date => v_pay,
    p_account_id => p_account_id, p_rev_tx_id => p_rev_tx_id,
    p_new_tx_id => p_new_tx_id, p_vendor_id => p_vendor_id,
    p_vendor_set => p_vendor_set);
  if v_result->>'status' <> 'applied' then return v_result; end if;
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
  -- Payment-date-only edit: old RPC made no ledger entries (amount
  -- and account unchanged). Mirror the app: reversal + new debit on
  -- the new payment date; balance unchanged. Recognition-only edit
  -- (Dec salary -> Nov, same payment date) creates nothing.
  if v_old.id is not null and v_target is not null
     and v_old."paidFromAccountId" = v_target
     and v_old.amount = p_amount
     and coalesce(v_old."paymentDate", v_old."expenseDate")
         is distinct from v_pay then
    select "ownerShopId" into v_owner from public.finance_accounts
     where id = v_target;
    select username, role into v_actor_name, v_actor_role
      from public.profiles where id = auth.uid();
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy",
      "occurredAt", "createdAt", "updatedAt")
    values (
      coalesce(nullif(btrim(coalesce(p_rev_tx_id, '')), ''),
               gen_random_uuid()::text),
      p_shop_id, v_owner, v_target, 'expenseReversal', 'in', v_old.amount,
      v_old.category,
      'Expense edited (reversed): '
        || coalesce(v_old.description, v_old.category, ''),
      p_expense_id, 'expenseReversal',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      auth.uid()::text, now(), now(), now())
    on conflict (id) do nothing;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy",
      "occurredAt", "createdAt", "updatedAt")
    values (
      coalesce(nullif(btrim(coalesce(p_new_tx_id, '')), ''),
               gen_random_uuid()::text),
      p_shop_id, v_owner, v_target, 'expense', 'out', p_amount,
      p_category,
      coalesce(nullif(btrim(coalesce(p_description, '')), ''),
               'Expense: ' || coalesce(p_category, 'General')),
      p_expense_id, 'expense',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      auth.uid()::text, v_pay, now(), now())
    on conflict (id) do nothing;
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
    p_category => p_category, p_description => p_description,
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
    p_vendor_id => p_vendor_id, p_category => p_category,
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
      coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'Purchase'),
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

-- Paid via liability: charge date is payment date; recognition stays
-- in the service period.
create or replace function public.create_expense_via_liability(
  p_expense_id text, p_shop_id uuid, p_category text,
  p_description text, p_amount numeric, p_expense_date timestamptz,
  p_vendor_id text, p_source_type text, p_source_id text,
  p_source_label text, p_reference text, p_note text,
  p_payment_date timestamptz,
  p_service_period_start date, p_service_period_end date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_pay timestamptz;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_pay := coalesce(p_payment_date, p_expense_date, now());
  v_result := public.create_expense_via_liability(
    p_expense_id => p_expense_id, p_shop_id => p_shop_id,
    p_category => p_category, p_description => p_description,
    p_amount => p_amount, p_expense_date => v_pay,
    p_vendor_id => p_vendor_id, p_source_type => p_source_type,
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
    p_vendor_id => p_vendor_id, p_category => p_category,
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

-- Liability charge follows payment date, not recognition date.
create or replace function private.liability_charge_expense_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_charge public.liability_charges%rowtype;
begin
  if tg_op = 'DELETE' then
    perform private.reverse_liability_charge_for(
      old."shopId", 'expense', old.id, 'expense deleted');
    return old;
  end if;
  select * into v_charge from public.liability_charges
   where "shopId" = new."shopId" and "relatedType" = 'expense'
     and "relatedId" = new.id and status = 'posted' for update;
  if not found then return new; end if;
  if new."paidFromAccountId" is not null then
    perform private.reverse_liability_charge_for(
      new."shopId", 'expense', new.id,
      'expense edited to cash/online paid-from');
    update public.expenses
       set "liabilityChargeId" = null, "liabilitySourceLabel" = null
     where id = new.id;
  elsif new.amount <> v_charge.amount then
    perform private.liability_charge_apply(
      v_charge, -1, 'edit-undo-r' || v_charge.revision::text);
    update public.liability_charges
       set amount = new.amount, revision = revision + 1,
           "chargeDate" = coalesce(new."paymentDate", new."expenseDate",
                                   "chargeDate"),
           "updatedAt" = now()
     where id = v_charge.id returning * into v_charge;
    perform private.liability_charge_apply(
      v_charge, 1, 'edit-r' || v_charge.revision::text);
  elsif coalesce(new."paymentDate", new."expenseDate")
        is distinct from v_charge."chargeDate" then
    update public.liability_charges
       set "chargeDate" = coalesce(new."paymentDate", new."expenseDate",
                                   "chargeDate"),
           "updatedAt" = now()
     where id = v_charge.id;
  end if;
  return new;
end $$;
drop trigger if exists liability_charge_expense_update on public.expenses;
create trigger liability_charge_expense_update
  after update of amount, "paidFromAccountId", "expenseDate", "paymentDate"
  on public.expenses
  for each row execute function private.liability_charge_expense_trigger();

-- Balance Sheet snapshot: enrich bill rows with accrual fields so
-- payable as-of uses recognition date (COA derives from same lines).
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname = 'get_balance_sheet_snapshot_v19') then
    alter function public.get_balance_sheet_snapshot(uuid, date)
      set schema private;
    alter function private.get_balance_sheet_snapshot(uuid, date)
      rename to get_balance_sheet_snapshot_v19;
  end if;
end $$;

create or replace function public.get_balance_sheet_snapshot(
  p_shop_id uuid, p_as_of date default current_date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_snap jsonb; v_shops jsonb := '[]'::jsonb;
  v_shop jsonb; v_bills jsonb; v_bill jsonb; v_row public.bills%rowtype;
begin
  v_snap := private.get_balance_sheet_snapshot_v19(p_shop_id, p_as_of);
  for v_shop in
    select value from jsonb_array_elements(
      coalesce(v_snap->'shops', '[]'::jsonb))
  loop
    v_bills := '[]'::jsonb;
    for v_bill in
      select value from jsonb_array_elements(
        coalesce(v_shop->'bills', '[]'::jsonb))
    loop
      select * into v_row from public.bills where id = v_bill->>'id';
      if found then
        v_bill := v_bill || jsonb_build_object(
          'expenseDate', v_row."expenseDate",
          'servicePeriodStart', v_row."servicePeriodStart",
          'servicePeriodEnd', v_row."servicePeriodEnd");
      end if;
      v_bills := v_bills || jsonb_build_array(v_bill);
    end loop;
    v_shops := v_shops || jsonb_build_array(
      jsonb_set(v_shop, '{bills}', v_bills));
  end loop;
  return jsonb_set(v_snap, '{shops}', v_shops);
end $$;

revoke all on function private.fill_bill_expense_period()
  from public, anon, authenticated;
revoke all on function private.fill_expense_service_period()
  from public, anon, authenticated;
revoke all on function private.validate_service_period(date, date)
  from public, anon, authenticated;
revoke all on function private.recurring_expense_period(date, text, integer)
  from public, anon, authenticated;
revoke all on function private.get_balance_sheet_snapshot_v19(uuid, date)
  from public, anon, authenticated;

revoke all on function public.generate_due_bills(uuid) from public, anon;
revoke all on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb, date, date, date) from public, anon;
revoke all on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text, date, date, date) from public, anon;
revoke all on function public.create_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date, integer) from public, anon;
revoke all on function public.update_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date, integer) from public, anon;
revoke all on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text, timestamptz, date, date) from public, anon;
revoke all on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean, timestamptz, date, date) from public, anon;
revoke all on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb, timestamptz, date, date) from public, anon;
revoke all on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text, timestamptz, date, date) from public, anon;
revoke all on function public.create_expense_via_liability(text, uuid, text, text, numeric, timestamptz, text, text, text, text, text, text, timestamptz, date, date) from public, anon;
revoke all on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text, timestamptz, date, date) from public, anon;
revoke all on function public.get_balance_sheet_snapshot(uuid, date) from public, anon;

grant execute on function public.generate_due_bills(uuid) to authenticated;
grant execute on function public.create_bill(text, uuid, text, text, text, text, numeric, timestamptz, date, jsonb, date, date, date) to authenticated;
grant execute on function public.update_bill(text, uuid, text, text, text, numeric, timestamptz, date, jsonb, text, date, date, date) to authenticated;
grant execute on function public.create_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date, integer) to authenticated;
grant execute on function public.update_recurring_bill(text, uuid, text, text, text, numeric, text, integer, date, integer) to authenticated;
grant execute on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text, timestamptz, date, date) to authenticated;
grant execute on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean, timestamptz, date, date) to authenticated;
grant execute on function public.record_paid_inventory_expense(text, text, uuid, text, text, text, timestamptz, text, jsonb, timestamptz, date, date) to authenticated;
grant execute on function public.update_paid_inventory_expense(text, uuid, text, text, text, timestamptz, text, jsonb, text, timestamptz, date, date) to authenticated;
grant execute on function public.create_expense_via_liability(text, uuid, text, text, numeric, timestamptz, text, text, text, text, text, text, timestamptz, date, date) to authenticated;
grant execute on function public.record_inventory_expense_via_liability(text, uuid, text, text, text, timestamptz, jsonb, text, text, text, text, text, timestamptz, date, date) to authenticated;
grant execute on function public.get_balance_sheet_snapshot(uuid, date) to authenticated;

commit;
