-- Created by Muse (Sheru) — Muse SQL 25: Employee Advances + recoveries
-- Status: Not run yet.
-- =====================================================================
-- Advance paid to an employee is NOT salary expense:
--   source Cash/Online falls, Employee Advance Receivable
--   (Other Current Asset, COA 1150) rises. No P&L effect.
-- Recovery, three separate ways:
--   salaryDeduction: settles part of the GROSS salary bill
--     (bill_payments + amountPaid, paidFrom = advance receivable).
--     Salary expense stays gross in its service month (Muse SQL 23);
--     cash paid for salary is the net remainder via normal Pay Bill.
--     No second expense.
--   cashOnline: employee repays cash/online (account rises,
--     receivable falls).
--   allowanceOveruse: settles employee allowance-overuse/coil payable
--     (customer credit balance falls, receivable falls, no cash).
--     Kept separate from salary deduction.
-- Admin: all employees, create/edit/reverse/delete advance +
-- recoveries, audit in private.deleted_rows, idempotent by id,
-- over-recovery blocked. Cashier: no table/RPC except own advances
-- after entering own employee code (same code as allowance).
-- Dashboard receivable detail + Balance Sheet read the receivable
-- finance account once; per-employee outstanding is in the options
-- RPC / Employee Allowance > Advances tab. Apply after SQL 24.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.balance_sheet_admin(uuid)') is null
     or to_regprocedure('private.finance_check_write_account(uuid,text)') is null
     or to_regclass('public.employee_allowances') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.bills') is null
     or to_regclass('public.bill_payments') is null
     or to_regclass('public.customers') is null
     or to_regclass('public.credits') is null then
    raise exception 'apply Muse SQL 7/19-24 first';
  end if;
end $$;

do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.finance_transactions'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%referenceType%'
  loop
    execute format('alter table public.finance_transactions drop constraint %I', v_name);
  end loop;
  alter table public.finance_transactions
    add constraint finance_transactions_reference_type_check
    check ("referenceType" is null or "referenceType" in
      ('sale','saleReversal','transfer','payout','expense','expenseReversal',
       'credit','opening','adjustment','cashReconciliation','customerCashExchange',
       'fundAddition','liabilityPayment','crossShopSettlement',
       'employeeAdvance','employeeAdvanceRecovery'));
end $$;

alter table public.bill_payments
  add column if not exists "employeeAdvanceRecoveryId" text;

create table if not exists public.employee_advances (
  id                    text primary key,
  "shopId"              uuid not null references auth.users(id),
  "allowanceId"         text not null references public.employee_allowances(id),
  "customerId"          text not null references public.customers(id),
  "employeeName"        text not null,
  "employeeKey"         text not null default '',
  amount                numeric not null check (amount > 0 and amount = trunc(amount)),
  "advanceDate"         timestamptz not null default now(),
  "sourceAccountId"     text not null references public.finance_accounts(id),
  "sourceAccountName"   text,
  "receivableAccountId" text not null references public.finance_accounts(id),
  "recoverySalaryMonth" text check ("recoverySalaryMonth" is null
                          or "recoverySalaryMonth" ~ '^\d{4}-\d{2}$'),
  "installmentAmount"   numeric check ("installmentAmount" is null
                          or ("installmentAmount" > 0
                              and "installmentAmount" = trunc("installmentAmount"))),
  "installmentCount"    integer check ("installmentCount" is null
                          or "installmentCount" > 0),
  reference             text,
  note                  text,
  status                text not null default 'posted'
                          check (status in ('posted','reversed')),
  revision              integer not null default 1,
  "actorName"           text,
  "createdBy"           text,
  "reversedBy"          text,
  "reversedByName"      text,
  "reversedAt"          timestamptz,
  "reverseReason"       text,
  "createdAt"           timestamptz not null default now(),
  "updatedAt"           timestamptz not null default now()
);
create index if not exists employee_advances_shop_idx
  on public.employee_advances ("shopId", status, "advanceDate" desc);
create index if not exists employee_advances_employee_idx
  on public.employee_advances ("allowanceId", status);

create table if not exists public.employee_advance_recoveries (
  id                    text primary key,
  "shopId"              uuid not null references auth.users(id),
  "advanceId"           text not null references public.employee_advances(id),
  "allowanceId"         text not null,
  "customerId"          text not null,
  "employeeName"        text not null,
  "recoveryType"        text not null check ("recoveryType" in
                          ('salaryDeduction','cashOnline','allowanceOveruse')),
  amount                numeric not null check (amount > 0 and amount = trunc(amount)),
  "recoveryDate"        timestamptz not null default now(),
  "salaryMonth"         text check ("salaryMonth" is null
                          or "salaryMonth" ~ '^\d{4}-\d{2}$'),
  "salaryBillId"        text references public.bills(id),
  "salaryBillLabel"     text,
  "billPaymentId"       text,
  "accountId"           text references public.finance_accounts(id),
  "accountName"         text,
  "receivableAccountId" text not null references public.finance_accounts(id),
  reference             text,
  note                  text,
  status                text not null default 'posted'
                          check (status in ('posted','reversed')),
  revision              integer not null default 1,
  "outstandingBefore"   numeric,
  "outstandingAfter"    numeric,
  "actorName"           text,
  "createdBy"           text,
  "reversedBy"          text,
  "reversedByName"      text,
  "reversedAt"          timestamptz,
  "reverseReason"       text,
  "createdAt"           timestamptz not null default now(),
  "updatedAt"           timestamptz not null default now(),
  check (("recoveryType" = 'salaryDeduction') = ("salaryBillId" is not null)),
  check (("recoveryType" = 'cashOnline') = ("accountId" is not null))
);
create index if not exists employee_advance_recoveries_advance_idx
  on public.employee_advance_recoveries ("advanceId", status, "recoveryDate");
create index if not exists employee_advance_recoveries_shop_idx
  on public.employee_advance_recoveries ("shopId", status, "recoveryDate" desc);

alter table public.employee_advances enable row level security;
alter table public.employee_advance_recoveries enable row level security;
drop policy if exists employee_advances_select on public.employee_advances;
create policy employee_advances_select on public.employee_advances
  for select using (
    not private.is_cashier() and private.legacy_is_shop_admin("shopId"));
drop policy if exists employee_advance_recoveries_select
  on public.employee_advance_recoveries;
create policy employee_advance_recoveries_select
  on public.employee_advance_recoveries
  for select using (
    not private.is_cashier() and private.legacy_is_shop_admin("shopId"));
revoke all on table public.employee_advances,
  public.employee_advance_recoveries from public, anon;
grant select on table public.employee_advances,
  public.employee_advance_recoveries to authenticated;

-- Salary-deduction bill payments are managed through the recovery.
create or replace function private.employee_advance_bill_payment_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.employee_advance', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if old."employeeAdvanceRecoveryId" is not null then
    raise exception 'This salary bill payment is an employee advance deduction. Edit, reverse or delete the recovery in Employee Allowance > Advances so the advance and salary bill move together.'
      using errcode = '22023';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function private.employee_advance_bill_payment_guard()
  from public, anon, authenticated;
drop trigger if exists bill_payments_employee_advance_guard on public.bill_payments;
create trigger bill_payments_employee_advance_guard
  before update or delete on public.bill_payments
  for each row execute function private.employee_advance_bill_payment_guard();

-- One Employee Advance Receivable account per shop + COA 1150 mapping.
create or replace function private.ensure_employee_advance_receivable(p_shop uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_id text := 'employee-advance-receivable:' || p_shop::text;
begin
  insert into public.finance_accounts (
    id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope",
    "accessScope","isOverdrawn","isArchived","createdAt","updatedAt")
  values (v_id, p_shop, p_shop, 'Employee Advance Receivable',
          'secondaryBank', 0, 'otherCurrentAsset', 'shopOnly',
          'adminOnly', false, false, now(), now())
  on conflict (id) do update set
    "accountClass" = 'otherCurrentAsset', "accessScope" = 'adminOnly',
    "isArchived" = false, "updatedAt" = now();
  if to_regclass('public.chart_of_accounts') is not null then
    insert into public.chart_of_accounts (
      id,"shopId",code,name,statement,section,"accountClass","normalBalance",
      "shopScope","counterpartyType","cashFlowCategory","isActive","isSystem",
      "sortOrder",note,"createdBy")
    values ('coa:' || p_shop::text || ':1150', p_shop, '1150',
            'Employee Advances Receivable', 'balanceSheet', 'currentAssets',
            'Other Current Asset', 'debit', 'shopOnly', 'employee',
            'operating', true, true, 115,
            'Salary advances recoverable from employees; not salary expense',
            'Muse SQL 25')
    on conflict ("shopId", code) do nothing;
    if to_regclass('public.coa_mappings') is not null then
      insert into public.coa_mappings (
        id,"shopId","coaId","sourceType","sourceId","sourceLabel","isActive")
      select 'coamap:' || p_shop::text || ':employee-advance-receivable',
             p_shop, c.id, 'financeAccount', v_id,
             'Employee Advance Receivable', true
        from public.chart_of_accounts c
       where c."shopId" = p_shop and c.code = '1150'
      on conflict ("shopId","sourceType","sourceId") do update set
        "coaId" = excluded."coaId", "isActive" = true, "updatedAt" = now();
    end if;
  end if;
  return v_id;
end $$;
revoke all on function private.ensure_employee_advance_receivable(uuid)
  from public, anon, authenticated;

create or replace function private.employee_advance_outstanding(
  p_advance_id text, p_exclude_recovery_id text default null)
returns numeric language sql stable security definer set search_path = '' as $$
  select case when a.status <> 'posted' then 0
    else round((a.amount - coalesce((
      select sum(r.amount) from public.employee_advance_recoveries r
       where r."advanceId" = a.id and r.status = 'posted'
         and (p_exclude_recovery_id is null or r.id <> p_exclude_recovery_id)
    ), 0)) * 100) / 100 end
    from public.employee_advances a where a.id = p_advance_id
$$;
revoke all on function private.employee_advance_outstanding(text,text)
  from public, anon, authenticated;

create or replace function private.employee_advance_apply(
  p_row public.employee_advances, p_sign integer, p_suffix text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_desc text := 'Employee advance — ' || p_row."employeeName";
  v_notes text := concat_ws(' · ', nullif(p_row.reference,''),
    nullif(p_row.note,''),
    case when p_row."recoverySalaryMonth" is not null
      then 'Recover from salary ' || p_row."recoverySalaryMonth" end,
    'Advance receivable; not salary expense, no P&L effect');
begin
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values ('empadv:' || p_row.id || ':source:' || p_suffix,
    p_row."shopId", p_row."shopId", p_row."sourceAccountId",
    p_row."receivableAccountId", 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'employeeAdvance',
    coalesce(p_row."actorName",'Admin'), 'admin', auth.uid()::text,
    p_row."advanceDate", now(), now())
  on conflict (id) do nothing;
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values ('empadv:' || p_row.id || ':receivable:' || p_suffix,
    p_row."shopId", p_row."shopId", p_row."receivableAccountId",
    p_row."sourceAccountId", 'adjustment',
    case when p_sign > 0 then 'in' else 'out' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'employeeAdvance',
    coalesce(p_row."actorName",'Admin'), 'admin', auth.uid()::text,
    p_row."advanceDate", now(), now())
  on conflict (id) do nothing;
end $$;
revoke all on function private.employee_advance_apply(public.employee_advances,integer,text)
  from public, anon, authenticated;

-- Recovery legs. Salary deduction also settles the gross salary bill;
-- allowance overuse also settles employee credit payable.
create or replace function private.employee_advance_recovery_apply(
  p_row public.employee_advance_recoveries, p_sign integer, p_suffix text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_desc text := case p_row."recoveryType"
    when 'salaryDeduction' then 'Advance recovery — salary deduction — ' || p_row."employeeName"
    when 'cashOnline' then 'Advance repayment — ' || p_row."employeeName"
    else 'Advance recovery — allowance overuse deduction — ' || p_row."employeeName" end;
  v_notes text := concat_ws(' · ', nullif(p_row.reference,''),
    nullif(p_row.note,''),
    case when p_row."salaryMonth" is not null
      then 'Salary month ' || p_row."salaryMonth" end,
    case when p_row."recoveryType" = 'salaryDeduction'
      then 'Gross salary expense unchanged; net salary cash is the bill remainder'
      when p_row."recoveryType" = 'allowanceOveruse'
      then 'Settles allowance overuse payable; separate from salary'
      else 'Employee repaid advance' end);
  v_bill public.bills%rowtype;
  v_new_paid numeric;
begin
  -- Receivable falls on recovery, rises again on undo.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values ('empadvrec:' || p_row.id || ':receivable:' || p_suffix,
    p_row."shopId", p_row."shopId", p_row."receivableAccountId",
    p_row."accountId", 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'employeeAdvanceRecovery',
    coalesce(p_row."actorName",'Admin'), 'admin', auth.uid()::text,
    p_row."recoveryDate", now(), now())
  on conflict (id) do nothing;

  if p_row."recoveryType" = 'cashOnline' then
    insert into public.finance_transactions (
      id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
      amount,description,notes,"referenceId","referenceType","actorName",
      "actorRole","createdBy","occurredAt","createdAt","updatedAt")
    values ('empadvrec:' || p_row.id || ':account:' || p_suffix,
      p_row."shopId", p_row."shopId", p_row."accountId",
      p_row."receivableAccountId", 'adjustment',
      case when p_sign > 0 then 'in' else 'out' end,
      p_row.amount, v_desc, v_notes, p_row.id, 'employeeAdvanceRecovery',
      coalesce(p_row."actorName",'Admin'), 'admin', auth.uid()::text,
      p_row."recoveryDate", now(), now())
    on conflict (id) do nothing;
  elsif p_row."recoveryType" = 'salaryDeduction' then
    select * into v_bill from public.bills where id = p_row."salaryBillId" for update;
    perform set_config('app.employee_advance', 'on', true);
    if p_sign > 0 then
      insert into public.bill_payments (
        id,"shopId","billId","vendorId",amount,"paidFromAccountId",
        "financeTransactionId","paymentDate","actorName","actorRole",
        "createdBy","employeeAdvanceRecoveryId")
      values (p_row."billPaymentId", p_row."shopId", p_row."salaryBillId",
        v_bill."vendorId", p_row.amount, p_row."receivableAccountId",
        'empadvrec:' || p_row.id || ':receivable:' || p_suffix,
        p_row."recoveryDate", coalesce(p_row."actorName",'Admin'), 'admin',
        auth.uid()::text, p_row.id)
      on conflict (id) do nothing;
      if found then
        v_new_paid := v_bill."amountPaid" + p_row.amount;
        update public.bills set "amountPaid" = v_new_paid,
          status = case when v_new_paid >= amount then 'paid'
                        else 'partly_paid' end,
          "updatedAt" = now() where id = p_row."salaryBillId";
      end if;
    else
      delete from public.bill_payments where id = p_row."billPaymentId";
      if found then
        v_new_paid := greatest(0, v_bill."amountPaid" - p_row.amount);
        update public.bills set "amountPaid" = v_new_paid,
          status = case when v_new_paid >= amount then 'paid'
                        when v_new_paid > 0 then 'partly_paid'
                        else 'unpaid' end,
          "updatedAt" = now() where id = p_row."salaryBillId";
      end if;
    end if;
    perform set_config('app.employee_advance', '', true);
  else -- allowanceOveruse
    if p_sign > 0 then
      insert into public.credits (
        id,"shopId","customerId","transactionType",amount,description,
        "actorName","actorRole","createdBy","createdAt","createdAtClient")
      values ('advance-recovery:' || p_row.id, p_row."shopId",
        p_row."customerId", 'taken', p_row.amount,
        'Allowance overuse settled from employee advance — ' || p_row."employeeName",
        coalesce(p_row."actorName",'Admin'), 'admin', auth.uid()::text,
        p_row."recoveryDate", p_row."recoveryDate"::text)
      on conflict (id) do nothing;
      if found then
        update public.customers
           set "creditBalance" = round(("creditBalance" - p_row.amount) * 100) / 100,
               "updatedAt" = now()
         where id = p_row."customerId" and "shopId" = p_row."shopId";
      end if;
    else
      delete from public.credits where id = 'advance-recovery:' || p_row.id;
      if found then
        update public.customers
           set "creditBalance" = round(("creditBalance" + p_row.amount) * 100) / 100,
               "updatedAt" = now()
         where id = p_row."customerId" and "shopId" = p_row."shopId";
      end if;
    end if;
  end if;
end $$;
revoke all on function private.employee_advance_recovery_apply(public.employee_advance_recoveries,integer,text)
  from public, anon, authenticated;

create or replace function private.employee_advance_validate(
  p_shop uuid, p_allowance_id text, p_source_account_id text,
  p_amount numeric, p_date timestamptz,
  p_exclude_advance_id text default null)
returns table(employee_name text, employee_key text, customer_id text,
              source_name text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.employee_allowances%rowtype;
  v_source public.finance_accounts%rowtype;
  v_old public.employee_advances%rowtype;
  v_available numeric;
begin
  perform private.balance_sheet_admin(p_shop);
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Advance amount must be whole rupees above zero.'
      using errcode = '22023';
  end if;
  if p_date is not null and p_date > now() + interval '1 day' then
    raise exception 'Advance date cannot be in the future.' using errcode = '22023';
  end if;
  select * into v_profile from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop and "isActive";
  if not found then
    raise exception 'Employee not found in this shop. Add the employee in Employee Allowance setup first.'
      using errcode = '22023';
  end if;
  v_source := private.finance_check_write_account(p_shop, p_source_account_id);
  if v_source."ownerShopId" <> p_shop
     or coalesce(v_source."accountClass",'online') not in ('cash','online')
     or v_source."counterpartyShopId" is not null then
    raise exception 'Pay advance only from this shop Cash/Online account (Askari own share allowed for admin).'
      using errcode = '22023';
  end if;
  if p_exclude_advance_id is not null then
    select * into v_old from public.employee_advances where id = p_exclude_advance_id;
  end if;
  v_available := v_source.balance
    + case when v_old.id is not null and v_old.status = 'posted'
             and v_old."sourceAccountId" = p_source_account_id
           then v_old.amount else 0 end;
  if p_amount > v_available then
    raise exception 'Advance Rs % is more than % balance Rs %.',
      p_amount, v_source.name, v_available using errcode = '22023';
  end if;
  employee_name := v_profile."employeeName";
  employee_key := coalesce(v_profile."employeeKey",'');
  customer_id := v_profile."customerId";
  source_name := v_source.name;
  return next;
end $$;
revoke all on function private.employee_advance_validate(uuid,text,text,numeric,timestamptz,text)
  from public, anon, authenticated;

create or replace function public.create_employee_advance(
  p_id text, p_shop_id uuid, p_allowance_id text, p_source_account_id text,
  p_amount numeric, p_advance_date timestamptz default now(),
  p_recovery_salary_month text default null,
  p_installment_amount numeric default null,
  p_installment_count integer default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.employee_advances%rowtype;
  v_check record;
  v_receivable text;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_id),'') = '' then
    raise exception 'Advance id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.employee_advances where id = p_id;
  if found then
    if v_row."shopId" = p_shop_id and v_row."allowanceId" = p_allowance_id
       and v_row."sourceAccountId" = p_source_account_id
       and v_row.amount = p_amount then
      return jsonb_build_object('status','duplicate','advance',to_jsonb(v_row));
    end if;
    raise exception 'That advance id already exists with different details.'
      using errcode = '22023';
  end if;
  select * into v_check from private.employee_advance_validate(
    p_shop_id, p_allowance_id, p_source_account_id, p_amount,
    coalesce(p_advance_date, now()), null);
  v_receivable := private.ensure_employee_advance_receivable(p_shop_id);
  insert into public.employee_advances (
    id,"shopId","allowanceId","customerId","employeeName","employeeKey",
    amount,"advanceDate","sourceAccountId","sourceAccountName",
    "receivableAccountId","recoverySalaryMonth","installmentAmount",
    "installmentCount",reference,note,status,revision,"actorName","createdBy")
  values (p_id, p_shop_id, p_allowance_id, v_check.customer_id,
    v_check.employee_name, v_check.employee_key, p_amount,
    coalesce(p_advance_date, now()), p_source_account_id, v_check.source_name,
    v_receivable, nullif(btrim(coalesce(p_recovery_salary_month,'')),''),
    p_installment_amount, p_installment_count,
    nullif(btrim(coalesce(p_reference,'')),''),
    nullif(btrim(coalesce(p_note,'')),''), 'posted', 1,
    private.balance_sheet_actor(), auth.uid()::text)
  returning * into v_row;
  perform private.employee_advance_apply(v_row, 1, 'r1');
  return jsonb_build_object('status','applied','advance',to_jsonb(v_row),
    'outstanding', p_amount);
end $$;
revoke all on function public.create_employee_advance(text,uuid,text,text,numeric,timestamptz,text,numeric,integer,text,text)
  from public, anon;
grant execute on function public.create_employee_advance(text,uuid,text,text,numeric,timestamptz,text,numeric,integer,text,text)
  to authenticated;

create or replace function public.update_employee_advance(
  p_id text, p_shop_id uuid, p_allowance_id text, p_source_account_id text,
  p_amount numeric, p_advance_date timestamptz default now(),
  p_recovery_salary_month text default null,
  p_installment_amount numeric default null,
  p_installment_count integer default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.employee_advances%rowtype;
  v_row public.employee_advances%rowtype;
  v_check record;
  v_recovered numeric;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_old from public.employee_advances
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Advance not found.' using errcode = '22023'; end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed advance cannot be edited.' using errcode = '22023';
  end if;
  select coalesce(sum(amount),0) into v_recovered
    from public.employee_advance_recoveries
   where "advanceId" = p_id and status = 'posted';
  if p_amount < v_recovered then
    raise exception 'Advance cannot be less than Rs % already recovered. Reverse a recovery first.',
      v_recovered using errcode = '22023';
  end if;
  select * into v_check from private.employee_advance_validate(
    p_shop_id, p_allowance_id, p_source_account_id, p_amount,
    coalesce(p_advance_date, v_old."advanceDate"), p_id);
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advances', v_old.id, p_shop_id, to_jsonb(v_old),
          auth.uid(), 'before employee advance edit');
  perform private.employee_advance_apply(v_old, -1, 'undo-r' || v_old.revision::text);
  update public.employee_advances set
    "allowanceId" = p_allowance_id, "customerId" = v_check.customer_id,
    "employeeName" = v_check.employee_name, "employeeKey" = v_check.employee_key,
    amount = p_amount,
    "advanceDate" = coalesce(p_advance_date, "advanceDate"),
    "sourceAccountId" = p_source_account_id,
    "sourceAccountName" = v_check.source_name,
    "recoverySalaryMonth" = nullif(btrim(coalesce(p_recovery_salary_month,'')),''),
    "installmentAmount" = p_installment_amount,
    "installmentCount" = p_installment_count,
    reference = nullif(btrim(coalesce(p_reference,'')),''),
    note = nullif(btrim(coalesce(p_note,'')),''),
    revision = revision + 1, "actorName" = private.balance_sheet_actor(),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.employee_advance_apply(v_row, 1, 'r' || v_row.revision::text);
  return jsonb_build_object('status','applied','advance',to_jsonb(v_row),
    'outstanding', private.employee_advance_outstanding(p_id, null));
end $$;
revoke all on function public.update_employee_advance(text,uuid,text,text,numeric,timestamptz,text,numeric,integer,text,text)
  from public, anon;
grant execute on function public.update_employee_advance(text,uuid,text,text,numeric,timestamptz,text,numeric,integer,text,text)
  to authenticated;

create or replace function public.reverse_employee_advance(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.employee_advances%rowtype; v_recovered numeric;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.employee_advances
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Advance not found.' using errcode = '22023'; end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','advance',to_jsonb(v_row));
  end if;
  select coalesce(sum(amount),0) into v_recovered
    from public.employee_advance_recoveries
   where "advanceId" = p_id and status = 'posted';
  if v_recovered > 0 then
    raise exception 'Rs % already recovered from this advance. Reverse/delete the recoveries first, then reverse the advance.',
      v_recovered using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advances', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
    coalesce(nullif(btrim(coalesce(p_reason,'')),''), 'employee advance reversed'));
  perform private.employee_advance_apply(v_row, -1, 'reverse-r' || v_row.revision::text);
  update public.employee_advances set status = 'reversed',
    "reversedBy" = auth.uid()::text,
    "reversedByName" = private.balance_sheet_actor(), "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')),''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','advance',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_employee_advance(text,uuid,text) from public, anon;
grant execute on function public.reverse_employee_advance(text,uuid,text) to authenticated;

create or replace function public.delete_employee_advance(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.employee_advances%rowtype; v_recovered numeric;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.employee_advances
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  select coalesce(sum(amount),0) into v_recovered
    from public.employee_advance_recoveries
   where "advanceId" = p_id and status = 'posted';
  if v_recovered > 0 then
    raise exception 'Rs % already recovered from this advance. Reverse/delete the recoveries first, then delete the advance.',
      v_recovered using errcode = '22023';
  end if;
  if v_row.status = 'posted' then
    perform private.employee_advance_apply(v_row, -1, 'delete-r' || v_row.revision::text);
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advances', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
    coalesce(nullif(btrim(coalesce(p_reason,'')),''), 'employee advance deleted'));
  delete from public.employee_advance_recoveries where "advanceId" = p_id;
  delete from public.employee_advances where id = p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_employee_advance(text,uuid,text) from public, anon;
grant execute on function public.delete_employee_advance(text,uuid,text) to authenticated;

create or replace function private.employee_advance_recovery_validate(
  p_shop uuid, p_advance_id text, p_type text, p_amount numeric,
  p_date timestamptz, p_salary_bill_id text, p_account_id text,
  p_exclude_recovery_id text default null)
returns table(advance_row public.employee_advances, outstanding numeric,
              salary_bill_label text, account_name text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_adv public.employee_advances%rowtype;
  v_bill public.bills%rowtype;
  v_account public.finance_accounts%rowtype;
  v_old public.employee_advance_recoveries%rowtype;
  v_credit numeric;
begin
  perform private.balance_sheet_admin(p_shop);
  if p_type not in ('salaryDeduction','cashOnline','allowanceOveruse') then
    raise exception 'Recovery type must be salary deduction, cash/online repayment or allowance overuse deduction.'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Recovery amount must be whole rupees above zero.'
      using errcode = '22023';
  end if;
  if p_date is not null and p_date > now() + interval '1 day' then
    raise exception 'Recovery date cannot be in the future.' using errcode = '22023';
  end if;
  select * into v_adv from public.employee_advances
   where id = p_advance_id and "shopId" = p_shop;
  if not found or v_adv.status <> 'posted' then
    raise exception 'Advance not found or already reversed.' using errcode = '22023';
  end if;
  outstanding := private.employee_advance_outstanding(
    p_advance_id, p_exclude_recovery_id);
  if p_amount > outstanding then
    raise exception 'Recovery Rs % is more than advance outstanding Rs % for %.',
      p_amount, outstanding, v_adv."employeeName" using errcode = '22023';
  end if;
  if p_exclude_recovery_id is not null then
    select * into v_old from public.employee_advance_recoveries
     where id = p_exclude_recovery_id;
  end if;
  if p_type = 'salaryDeduction' then
    select * into v_bill from public.bills
     where id = p_salary_bill_id and "shopId" = p_shop;
    if not found or v_bill.status = 'void' or v_bill.kind <> 'expense' then
      raise exception 'Select an open salary bill in this shop.' using errcode = '22023';
    end if;
    if p_amount > (v_bill.amount - v_bill."amountPaid"
        + case when v_old.id is not null and v_old.status = 'posted'
                 and v_old."salaryBillId" = p_salary_bill_id
               then v_old.amount else 0 end) then
      raise exception 'Deduction Rs % is more than salary bill balance Rs %.',
        p_amount, v_bill.amount - v_bill."amountPaid" using errcode = '22023';
    end if;
    salary_bill_label := concat_ws(' — ', v_bill.category,
      nullif(btrim(v_bill.description),''),
      'gross Rs ' || v_bill.amount::text);
  elsif p_type = 'cashOnline' then
    v_account := private.finance_check_write_account(p_shop, p_account_id);
    if v_account."ownerShopId" <> p_shop
       or coalesce(v_account."accountClass",'online') not in ('cash','online')
       or v_account."counterpartyShopId" is not null then
      raise exception 'Repayment must be received in this shop Cash/Online account.'
        using errcode = '22023';
    end if;
    account_name := v_account.name;
  else
    select "creditBalance" into v_credit from public.customers
     where id = v_adv."customerId" and "shopId" = p_shop;
    v_credit := coalesce(v_credit, 0)
      + case when v_old.id is not null and v_old.status = 'posted'
               and v_old."recoveryType" = 'allowanceOveruse'
             then v_old.amount else 0 end;
    if p_amount > v_credit then
      raise exception 'Allowance overuse deduction Rs % is more than % allowance payable Rs %.',
        p_amount, v_adv."employeeName", v_credit using errcode = '22023';
    end if;
  end if;
  advance_row := v_adv;
  return next;
end $$;
revoke all on function private.employee_advance_recovery_validate(uuid,text,text,numeric,timestamptz,text,text,text)
  from public, anon, authenticated;

create or replace function public.create_employee_advance_recovery(
  p_id text, p_shop_id uuid, p_advance_id text, p_recovery_type text,
  p_amount numeric, p_recovery_date timestamptz default now(),
  p_salary_month text default null, p_salary_bill_id text default null,
  p_account_id text default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.employee_advance_recoveries%rowtype;
  v_check record;
begin
  perform private.balance_sheet_admin(p_shop_id);
  if coalesce(btrim(p_id),'') = '' then
    raise exception 'Recovery id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.employee_advance_recoveries where id = p_id;
  if found then
    if v_row."shopId" = p_shop_id and v_row."advanceId" = p_advance_id
       and v_row."recoveryType" = p_recovery_type and v_row.amount = p_amount then
      return jsonb_build_object('status','duplicate','recovery',to_jsonb(v_row));
    end if;
    raise exception 'That recovery id already exists with different details.'
      using errcode = '22023';
  end if;
  select * into v_check from private.employee_advance_recovery_validate(
    p_shop_id, p_advance_id, p_recovery_type, p_amount,
    coalesce(p_recovery_date, now()), p_salary_bill_id, p_account_id, null);
  insert into public.employee_advance_recoveries (
    id,"shopId","advanceId","allowanceId","customerId","employeeName",
    "recoveryType",amount,"recoveryDate","salaryMonth","salaryBillId",
    "salaryBillLabel","billPaymentId","accountId","accountName",
    "receivableAccountId",reference,note,status,revision,
    "outstandingBefore","outstandingAfter","actorName","createdBy")
  values (p_id, p_shop_id, p_advance_id,
    (v_check.advance_row)."allowanceId", (v_check.advance_row)."customerId",
    (v_check.advance_row)."employeeName", p_recovery_type, p_amount,
    coalesce(p_recovery_date, now()),
    nullif(btrim(coalesce(p_salary_month,'')),''),
    case when p_recovery_type = 'salaryDeduction' then p_salary_bill_id end,
    v_check.salary_bill_label,
    case when p_recovery_type = 'salaryDeduction'
         then 'empadv-billpay:' || p_id end,
    case when p_recovery_type = 'cashOnline' then p_account_id end,
    v_check.account_name, (v_check.advance_row)."receivableAccountId",
    nullif(btrim(coalesce(p_reference,'')),''),
    nullif(btrim(coalesce(p_note,'')),''), 'posted', 1,
    v_check.outstanding,
    round((v_check.outstanding - p_amount) * 100) / 100,
    private.balance_sheet_actor(), auth.uid()::text)
  returning * into v_row;
  perform private.employee_advance_recovery_apply(v_row, 1, 'r1');
  return jsonb_build_object('status','applied','recovery',to_jsonb(v_row),
    'outstanding', private.employee_advance_outstanding(p_advance_id, null));
end $$;
revoke all on function public.create_employee_advance_recovery(text,uuid,text,text,numeric,timestamptz,text,text,text,text,text)
  from public, anon;
grant execute on function public.create_employee_advance_recovery(text,uuid,text,text,numeric,timestamptz,text,text,text,text,text)
  to authenticated;

create or replace function public.update_employee_advance_recovery(
  p_id text, p_shop_id uuid, p_recovery_type text, p_amount numeric,
  p_recovery_date timestamptz default now(),
  p_salary_month text default null, p_salary_bill_id text default null,
  p_account_id text default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.employee_advance_recoveries%rowtype;
  v_row public.employee_advance_recoveries%rowtype;
  v_check record;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_old from public.employee_advance_recoveries
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Recovery not found.' using errcode = '22023'; end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed recovery cannot be edited.' using errcode = '22023';
  end if;
  select * into v_check from private.employee_advance_recovery_validate(
    p_shop_id, v_old."advanceId", p_recovery_type, p_amount,
    coalesce(p_recovery_date, v_old."recoveryDate"),
    p_salary_bill_id, p_account_id, p_id);
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advance_recoveries', v_old.id, p_shop_id, to_jsonb(v_old),
          auth.uid(), 'before employee advance recovery edit');
  perform private.employee_advance_recovery_apply(
    v_old, -1, 'undo-r' || v_old.revision::text);
  update public.employee_advance_recoveries set
    "recoveryType" = p_recovery_type, amount = p_amount,
    "recoveryDate" = coalesce(p_recovery_date, "recoveryDate"),
    "salaryMonth" = nullif(btrim(coalesce(p_salary_month,'')),''),
    "salaryBillId" = case when p_recovery_type = 'salaryDeduction'
                          then p_salary_bill_id end,
    "salaryBillLabel" = v_check.salary_bill_label,
    "billPaymentId" = case when p_recovery_type = 'salaryDeduction'
                           then 'empadv-billpay:' || p_id end,
    "accountId" = case when p_recovery_type = 'cashOnline' then p_account_id end,
    "accountName" = v_check.account_name,
    reference = nullif(btrim(coalesce(p_reference,'')),''),
    note = nullif(btrim(coalesce(p_note,'')),''),
    revision = revision + 1,
    "outstandingBefore" = v_check.outstanding,
    "outstandingAfter" = round((v_check.outstanding - p_amount) * 100) / 100,
    "actorName" = private.balance_sheet_actor(), "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.employee_advance_recovery_apply(v_row, 1, 'r' || v_row.revision::text);
  return jsonb_build_object('status','applied','recovery',to_jsonb(v_row),
    'outstanding', private.employee_advance_outstanding(v_row."advanceId", null));
end $$;
revoke all on function public.update_employee_advance_recovery(text,uuid,text,numeric,timestamptz,text,text,text,text,text)
  from public, anon;
grant execute on function public.update_employee_advance_recovery(text,uuid,text,numeric,timestamptz,text,text,text,text,text)
  to authenticated;

create or replace function public.reverse_employee_advance_recovery(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.employee_advance_recoveries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.employee_advance_recoveries
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Recovery not found.' using errcode = '22023'; end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','recovery',to_jsonb(v_row));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advance_recoveries', v_row.id, p_shop_id, to_jsonb(v_row),
    auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                          'employee advance recovery reversed'));
  perform private.employee_advance_recovery_apply(
    v_row, -1, 'reverse-r' || v_row.revision::text);
  update public.employee_advance_recoveries set status = 'reversed',
    "reversedBy" = auth.uid()::text,
    "reversedByName" = private.balance_sheet_actor(), "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')),''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','recovery',to_jsonb(v_row),
    'outstanding', private.employee_advance_outstanding(v_row."advanceId", null));
end $$;
revoke all on function public.reverse_employee_advance_recovery(text,uuid,text)
  from public, anon;
grant execute on function public.reverse_employee_advance_recovery(text,uuid,text)
  to authenticated;

create or replace function public.delete_employee_advance_recovery(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.employee_advance_recoveries%rowtype;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_row from public.employee_advance_recoveries
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row.status = 'posted' then
    perform private.employee_advance_recovery_apply(
      v_row, -1, 'delete-r' || v_row.revision::text);
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('employee_advance_recoveries', v_row.id, p_shop_id, to_jsonb(v_row),
    auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                          'employee advance recovery deleted'));
  delete from public.employee_advance_recoveries where id = p_id;
  return jsonb_build_object('status','applied',
    'outstanding', private.employee_advance_outstanding(v_row."advanceId", null));
end $$;
revoke all on function public.delete_employee_advance_recovery(text,uuid,text)
  from public, anon;
grant execute on function public.delete_employee_advance_recovery(text,uuid,text)
  to authenticated;

-- Admin options/history/summaries for Employee Allowance > Advances.
create or replace function public.get_employee_advance_options(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_receivable text := 'employee-advance-receivable:' || p_shop_id::text;
        v_result jsonb;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select jsonb_build_object(
    'receivableAccount', (
      select jsonb_build_object('id', a.id, 'name', a.name, 'balance', a.balance)
        from public.finance_accounts a where a.id = v_receivable),
    'employees', coalesce((
      select jsonb_agg(jsonb_build_object(
        'allowanceId', e.id, 'customerId', e."customerId",
        'employeeName', e."employeeName", 'employeeKey', e."employeeKey",
        'allowancePayable', coalesce(c."creditBalance", 0),
        'advanceOutstanding', coalesce((
          select sum(private.employee_advance_outstanding(a.id, null))
            from public.employee_advances a
           where a."allowanceId" = e.id and a.status = 'posted'), 0)
      ) order by lower(e."employeeName"))
        from public.employee_allowances e
        left join public.customers c on c.id = e."customerId"
       where e."shopId" = p_shop_id and e."isActive"
    ), '[]'::jsonb),
    'sourceAccounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'accountClass', a."accountClass",
        'balance', a.balance, 'accessScope', a."accessScope")
        order by lower(a.name))
        from public.finance_accounts a
       where a."ownerShopId" = p_shop_id and not a."isArchived"
         and coalesce(a."accountClass",'online') in ('cash','online')
         and a."counterpartyShopId" is null
    ), '[]'::jsonb),
    'salaryBills', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'category', b.category, 'description', b.description,
        'vendorName', v.name, 'amount', b.amount,
        'amountPaid', b."amountPaid",
        'balance', round((b.amount - b."amountPaid") * 100) / 100,
        'dueDate', b."dueDate", 'expenseDate', b."expenseDate",
        'servicePeriodStart', b."servicePeriodStart",
        'servicePeriodEnd', b."servicePeriodEnd", 'status', b.status)
        order by b."dueDate" nulls last, b."billDate")
        from public.bills b
        left join public.vendors v on v.id = b."vendorId"
       where b."shopId" = p_shop_id and b.kind = 'expense'
         and b.status in ('unpaid','partly_paid')
         and b.amount > b."amountPaid"
    ), '[]'::jsonb),
    'advances', coalesce((
      select jsonb_agg(to_jsonb(a) || jsonb_build_object(
        'outstanding', private.employee_advance_outstanding(a.id, null),
        'recovered', round((a.amount
          - private.employee_advance_outstanding(a.id, null)) * 100) / 100)
        order by a."advanceDate" desc, a."createdAt" desc)
        from public.employee_advances a where a."shopId" = p_shop_id
    ), '[]'::jsonb),
    'recoveries', coalesce((
      select jsonb_agg(to_jsonb(r) order by r."recoveryDate" desc, r."createdAt" desc)
        from public.employee_advance_recoveries r where r."shopId" = p_shop_id
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_employee_advance_options(uuid) from public, anon;
grant execute on function public.get_employee_advance_options(uuid) to authenticated;

-- Employee own view by code (cashier counter included): own advances
-- in this shop + linked shops with the same employeeKey only.
create or replace function public.get_employee_advances_by_code(
  p_shop_id uuid, p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.employee_allowances%rowtype;
  v_result jsonb;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  select * into v_profile from public.employee_allowances
   where "shopId" = p_shop_id and "isActive"
     and "employeeCodeHash" = encode(sha256(convert_to(
       p_shop_id::text || ':' || btrim(coalesce(p_code,'')), 'UTF8')), 'hex');
  if not found then
    return jsonb_build_object('status','invalid_code');
  end if;
  select jsonb_build_object(
    'status', 'ok',
    'employeeName', v_profile."employeeName",
    'employeeKey', v_profile."employeeKey",
    'totalOutstanding', coalesce((
      select sum(private.employee_advance_outstanding(a.id, null))
        from public.employee_advances a
       where a.status = 'posted'
         and (a."allowanceId" = v_profile.id
              or (v_profile."employeeKey" <> ''
                  and a."employeeKey" = v_profile."employeeKey"
                  and exists (select 1 from public.shop_links l
                       where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                          or (l."shopB" = p_shop_id and l."shopA" = a."shopId"))))
    ), 0),
    'advances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'shopName', private.transfer_shop_name(a."shopId"),
        'amount', a.amount, 'advanceDate', a."advanceDate",
        'outstanding', private.employee_advance_outstanding(a.id, null),
        'recoverySalaryMonth', a."recoverySalaryMonth",
        'installmentAmount', a."installmentAmount",
        'installmentCount', a."installmentCount",
        'note', a.note, 'status', a.status,
        'recoveries', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', r.id, 'recoveryType', r."recoveryType",
            'amount', r.amount, 'recoveryDate', r."recoveryDate",
            'salaryMonth', r."salaryMonth", 'status', r.status)
            order by r."recoveryDate")
            from public.employee_advance_recoveries r
           where r."advanceId" = a.id), '[]'::jsonb)
      ) order by a."advanceDate" desc)
        from public.employee_advances a
       where a."allowanceId" = v_profile.id
          or (v_profile."employeeKey" <> ''
              and a."employeeKey" = v_profile."employeeKey"
              and exists (select 1 from public.shop_links l
                   where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                      or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_employee_advances_by_code(uuid,text)
  from public, anon;
grant execute on function public.get_employee_advances_by_code(uuid,text)
  to authenticated;

-- Salary / advance statement per employee + month. Gross salary is
-- the salary bill(s) for the service month (matched by employee name
-- in description/vendor, or by a linked advance deduction). Net
-- pending salary = gross - advance salary deductions - salary cash
-- already paid. Advances taken, allowance-overuse deductions and
-- cash repayments in the month are shown separately; outstanding
-- advance carried forward is as at month end.
create or replace function private.employee_salary_statement(
  p_shop uuid, p_allowance_id text, p_month text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.employee_allowances%rowtype;
  v_start date; v_end date; v_result jsonb;
begin
  if coalesce(p_month,'') !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be yyyy-MM.' using errcode = '22023';
  end if;
  v_start := (p_month || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;
  select * into v_profile from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop;
  if not found then
    raise exception 'Employee not found in this shop.' using errcode = '22023';
  end if;
  with salary_bills as (
    select b.*, v.name as vendor_name
      from public.bills b
      left join public.vendors v on v.id = b."vendorId"
     where b."shopId" = p_shop and b.kind = 'expense'
       and b.status <> 'void'
       and lower(b.category) like '%salary%'
       and (to_char(coalesce(b."servicePeriodStart", b."expenseDate",
                            (b."billDate" at time zone 'Asia/Karachi')::date),
                   'YYYY-MM') = p_month
            or b.id like 'salary-bill:' || p_allowance_id || ':' || p_month || '-%')
       and (b.description ilike '%' || v_profile."employeeName" || '%'
            or coalesce(v.name,'') ilike '%' || v_profile."employeeName" || '%'
            or exists (select 1 from public.employee_advance_recoveries r
                        where r."salaryBillId" = b.id
                          and r."allowanceId" = p_allowance_id
                          and r.status = 'posted'))
  ),
  bill_payments_split as (
    select
      coalesce(sum(p.amount) filter (
        where p."employeeAdvanceRecoveryId" is null), 0) as cash_paid,
      coalesce(sum(p.amount) filter (
        where p."employeeAdvanceRecoveryId" is not null), 0) as deducted,
      max(p."paymentDate") filter (
        where p."employeeAdvanceRecoveryId" is null) as last_cash_paid_at
      from public.bill_payments p
      join salary_bills b on b.id = p."billId"
  )
  select jsonb_build_object(
    'shopId', p_shop,
    'shopName', private.transfer_shop_name(p_shop),
    'employeeName', v_profile."employeeName",
    'employeeKey', v_profile."employeeKey",
    'allowanceId', v_profile.id,
    'month', p_month,
    'periodStart', v_start, 'periodEnd', v_end,
    'generatedAt', now(),
    'salaryCycle', private.employee_salary_cycle(p_shop, p_allowance_id, p_month),
    'grossSalary', coalesce(nullif((select sum(amount) from salary_bills), 0),
      (private.employee_salary_cycle(p_shop, p_allowance_id, p_month)
        ->>'grossSalary')::numeric, 0),
    'salaryBills', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'description', b.description,
        'vendorName', b.vendor_name, 'grossAmount', b.amount,
        'amountPaid', b."amountPaid",
        'balance', round((b.amount - b."amountPaid") * 100) / 100,
        'dueDate', b."dueDate", 'expenseDate', b."expenseDate",
        'servicePeriodStart', b."servicePeriodStart",
        'servicePeriodEnd', b."servicePeriodEnd", 'status', b.status)
        order by b."dueDate" nulls last)
        from salary_bills b), '[]'::jsonb),
    'salaryCashPaid', (select cash_paid from bill_payments_split),
    'salaryCashPaidDate', (select last_cash_paid_at from bill_payments_split),
    'advanceSalaryDeductions', (select deducted from bill_payments_split),
    'netPendingSalary', round((
      coalesce(nullif((select sum(amount) from salary_bills), 0),
        (private.employee_salary_cycle(p_shop, p_allowance_id, p_month)
          ->>'grossSalary')::numeric, 0)
      - (select cash_paid from bill_payments_split)
      - (select deducted from bill_payments_split)) * 100) / 100,
    'advancesTaken', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'advanceDate', a."advanceDate", 'amount', a.amount,
        'sourceAccountName', a."sourceAccountName",
        'recoverySalaryMonth', a."recoverySalaryMonth",
        'installmentAmount', a."installmentAmount",
        'installmentCount', a."installmentCount",
        'reference', a.reference, 'note', a.note,
        'outstanding', private.employee_advance_outstanding(a.id, null))
        order by a."advanceDate")
        from public.employee_advances a
       where a."allowanceId" = p_allowance_id and a.status = 'posted'
         and (a."advanceDate" at time zone 'Asia/Karachi')::date
             between v_start and v_end), '[]'::jsonb),
    'advancesTakenTotal', coalesce((
      select sum(a.amount) from public.employee_advances a
       where a."allowanceId" = p_allowance_id and a.status = 'posted'
         and (a."advanceDate" at time zone 'Asia/Karachi')::date
             between v_start and v_end), 0),
    'recoveries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'advanceId', r."advanceId",
        'recoveryType', r."recoveryType", 'amount', r.amount,
        'recoveryDate', r."recoveryDate", 'salaryMonth', r."salaryMonth",
        'salaryBillLabel', r."salaryBillLabel",
        'accountName', r."accountName",
        'reference', r.reference, 'note', r.note)
        order by r."recoveryDate")
        from public.employee_advance_recoveries r
       where r."allowanceId" = p_allowance_id and r.status = 'posted'
         and (r."recoveryDate" at time zone 'Asia/Karachi')::date
             between v_start and v_end), '[]'::jsonb),
    'cashRepaymentsTotal', coalesce((
      select sum(r.amount) from public.employee_advance_recoveries r
       where r."allowanceId" = p_allowance_id and r.status = 'posted'
         and r."recoveryType" = 'cashOnline'
         and (r."recoveryDate" at time zone 'Asia/Karachi')::date
             between v_start and v_end), 0),
    'allowanceOveruseDeductionsTotal', coalesce((
      select sum(r.amount) from public.employee_advance_recoveries r
       where r."allowanceId" = p_allowance_id and r.status = 'posted'
         and r."recoveryType" = 'allowanceOveruse'
         and (r."recoveryDate" at time zone 'Asia/Karachi')::date
             between v_start and v_end), 0),
    'allowancePayableOutstanding', coalesce((
      select greatest("creditBalance", 0) from public.customers
       where id = v_profile."customerId" and "shopId" = p_shop), 0),
    'outstandingAdvanceCarriedForward', coalesce((
      select sum(a.amount - coalesce((
        select sum(r.amount) from public.employee_advance_recoveries r
         where r."advanceId" = a.id and r.status = 'posted'
           and (r."recoveryDate" at time zone 'Asia/Karachi')::date <= v_end
      ), 0))
        from public.employee_advances a
       where a."allowanceId" = p_allowance_id and a.status = 'posted'
         and (a."advanceDate" at time zone 'Asia/Karachi')::date <= v_end
    ), 0),
    'note', 'Gross salary is the service-month salary expense. Advance is a receivable, not salary expense. Net pending salary = gross - advance salary deductions - salary cash already paid.'
  ) into v_result;
  return v_result;
end $$;
revoke all on function private.employee_salary_statement(uuid,text,text)
  from public, anon, authenticated;

create or replace function public.get_employee_salary_statement(
  p_shop_id uuid, p_allowance_id text, p_month text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.balance_sheet_admin(p_shop_id);
  return private.employee_salary_statement(p_shop_id, p_allowance_id, p_month);
end $$;
revoke all on function public.get_employee_salary_statement(uuid,text,text)
  from public, anon;
grant execute on function public.get_employee_salary_statement(uuid,text,text)
  to authenticated;

create or replace function public.get_employee_salary_statement_by_code(
  p_shop_id uuid, p_code text, p_month text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_profile public.employee_allowances%rowtype;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  select * into v_profile from public.employee_allowances
   where "shopId" = p_shop_id and "isActive"
     and "employeeCodeHash" = encode(sha256(convert_to(
       p_shop_id::text || ':' || btrim(coalesce(p_code,'')), 'UTF8')), 'hex');
  if not found then
    return jsonb_build_object('status','invalid_code');
  end if;
  return jsonb_build_object('status','ok','statement',
    private.employee_salary_statement(p_shop_id, v_profile.id, p_month));
end $$;
revoke all on function public.get_employee_salary_statement_by_code(uuid,text,text)
  from public, anon;
grant execute on function public.get_employee_salary_statement_by_code(uuid,text,text)
  to authenticated;

-- Employee salary cycle: each employee has own cycle start day /
-- joining date (e.g. Saim joined 2nd, cycle 2nd to 1st next month;
-- Sabtain 1st). Default accrual month = cycle START month (Saim
-- 2 Dec-1 Jan accrues in December), payment due date separate and
-- configurable after cycle end. Optional daily-split accrual splits
-- P&L by actual service days across calendar months. Salary amount
-- has effective dates; no amount/due date is assumed.
create table if not exists public.employee_salary_profiles (
  id text primary key,
  "shopId" uuid not null references auth.users(id) on delete cascade,
  "allowanceId" text not null
    references public.employee_allowances(id) on delete restrict,
  "customerId" text not null,
  "employeeName" text not null,
  "employeeKey" text not null,
  "joiningDate" date,
  "leavingDate" date,
  "cycleStartDay" integer not null default 1
    check ("cycleStartDay" between 1 and 28),
  "accrualMode" text not null default 'cycleStartMonth'
    check ("accrualMode" in ('cycleStartMonth','dailySplit')),
  "dueAfterCycleEndDays" integer not null default 1
    check ("dueAfterCycleEndDays" between 0 and 62),
  "isActive" boolean not null default true,
  note text,
  "createdBy" uuid, "createdAt" timestamptz not null default now(),
  "updatedBy" uuid, "updatedAt" timestamptz not null default now(),
  unique ("shopId", "allowanceId"),
  check ("leavingDate" is null or "joiningDate" is null
         or "leavingDate" >= "joiningDate")
);
create table if not exists public.employee_salary_rates (
  id text primary key,
  "shopId" uuid not null references auth.users(id) on delete cascade,
  "profileId" text not null
    references public.employee_salary_profiles(id) on delete cascade,
  "monthlyAmount" numeric(14,2) not null check ("monthlyAmount" >= 0),
  "effectiveFrom" date not null,
  note text,
  "createdBy" uuid, "createdAt" timestamptz not null default now(),
  "updatedBy" uuid, "updatedAt" timestamptz not null default now(),
  unique ("profileId", "effectiveFrom")
);
alter table public.employee_salary_profiles enable row level security;
alter table public.employee_salary_rates enable row level security;
drop policy if exists employee_salary_profiles_admin_select
  on public.employee_salary_profiles;
create policy employee_salary_profiles_admin_select
  on public.employee_salary_profiles for select to authenticated
  using (not private.is_cashier() and private.legacy_is_shop_admin("shopId"));
drop policy if exists employee_salary_rates_admin_select
  on public.employee_salary_rates;
create policy employee_salary_rates_admin_select
  on public.employee_salary_rates for select to authenticated
  using (not private.is_cashier() and private.legacy_is_shop_admin("shopId"));
revoke insert, update, delete on public.employee_salary_profiles
  from authenticated;
revoke insert, update, delete on public.employee_salary_rates
  from authenticated;

create or replace function public.upsert_employee_salary_profile(
  p_shop_id uuid, p_allowance_id text, p_joining_date date default null,
  p_leaving_date date default null, p_cycle_start_day integer default 1,
  p_accrual_mode text default 'cycleStartMonth',
  p_due_after_cycle_end_days integer default 1,
  p_monthly_amount numeric default null,
  p_rate_effective_from date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_emp public.employee_allowances%rowtype;
  v_id text := 'salary-profile:' || p_allowance_id;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_emp from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop_id;
  if not found then
    raise exception 'Employee not found in this shop.' using errcode='22023';
  end if;
  if coalesce(p_cycle_start_day,0) not between 1 and 28 then
    raise exception 'Cycle start day must be 1-28.' using errcode='22023';
  end if;
  if coalesce(p_accrual_mode,'cycleStartMonth')
       not in ('cycleStartMonth','dailySplit') then
    raise exception 'Accrual mode must be cycleStartMonth or dailySplit.'
      using errcode='22023';
  end if;
  insert into public.employee_salary_profiles
    (id,"shopId","allowanceId","customerId","employeeName","employeeKey",
     "joiningDate","leavingDate","cycleStartDay","accrualMode",
     "dueAfterCycleEndDays",note,"createdBy","updatedBy")
  values (v_id,p_shop_id,p_allowance_id,v_emp."customerId",
          v_emp."employeeName",v_emp."employeeKey",p_joining_date,
          p_leaving_date,p_cycle_start_day,
          coalesce(p_accrual_mode,'cycleStartMonth'),
          coalesce(p_due_after_cycle_end_days,1),p_note,v_actor,v_actor)
  on conflict (id) do update set
    "joiningDate"=excluded."joiningDate",
    "leavingDate"=excluded."leavingDate",
    "cycleStartDay"=excluded."cycleStartDay",
    "accrualMode"=excluded."accrualMode",
    "dueAfterCycleEndDays"=excluded."dueAfterCycleEndDays",
    note=excluded.note,"updatedBy"=v_actor,"updatedAt"=now();
  if p_monthly_amount is not null then
    if p_monthly_amount < 0 or p_rate_effective_from is null then
      raise exception 'Salary amount needs an effective-from date.'
        using errcode='22023';
    end if;
    insert into public.employee_salary_rates
      (id,"shopId","profileId","monthlyAmount","effectiveFrom",note,
       "createdBy","updatedBy")
    values ('salary-rate:' || v_id || ':' || p_rate_effective_from::text,
            p_shop_id,v_id,p_monthly_amount,p_rate_effective_from,p_note,
            v_actor,v_actor)
    on conflict ("profileId","effectiveFrom") do update set
      "monthlyAmount"=excluded."monthlyAmount",note=excluded.note,
      "updatedBy"=v_actor,"updatedAt"=now();
  end if;
  return jsonb_build_object('status','applied','profileId',v_id);
end $$;
revoke all on function public.upsert_employee_salary_profile(
  uuid,text,date,date,integer,text,integer,numeric,date,text)
  from public, anon;
grant execute on function public.upsert_employee_salary_profile(
  uuid,text,date,date,integer,text,integer,numeric,date,text)
  to authenticated;

-- Cycle maths for a cycle-start month (yyyy-MM). Gross is pro-rata
-- joining/leaving service days / cycle days at the rate effective on
-- cycle start. Accrued till date is elapsed service days pro-rata.
create or replace function private.employee_salary_cycle(
  p_shop uuid, p_allowance_id text, p_month text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_profile public.employee_salary_profiles%rowtype;
  v_start date; v_end date; v_next date;
  v_rate numeric; v_cycle_days integer; v_service_days integer;
  v_gross numeric; v_accrued numeric; v_today date;
  v_service_start date; v_service_end date; v_elapsed_end date;
begin
  select * into v_profile from public.employee_salary_profiles
   where "shopId" = p_shop and "allowanceId" = p_allowance_id;
  if not found then return null; end if;
  v_start := (p_month || '-' ||
    lpad(v_profile."cycleStartDay"::text,2,'0'))::date;
  v_next := (v_start + interval '1 month')::date;
  v_end := v_next - 1;
  select "monthlyAmount" into v_rate
    from public.employee_salary_rates
   where "profileId" = v_profile.id and "effectiveFrom" <= v_start
   order by "effectiveFrom" desc limit 1;
  v_cycle_days := v_end - v_start + 1;
  v_service_start := greatest(v_start,
    coalesce(v_profile."joiningDate", v_start));
  v_service_end := least(v_end,
    coalesce(v_profile."leavingDate", v_end));
  v_service_days := greatest(v_service_end - v_service_start + 1, 0);
  if v_service_end < v_service_start then v_service_days := 0; end if;
  v_gross := case when v_rate is null then null
    else round(v_rate * v_service_days / v_cycle_days, 2) end;
  v_today := (now() at time zone 'Asia/Karachi')::date;
  v_elapsed_end := least(v_service_end, v_today);
  v_accrued := case when v_rate is null or v_elapsed_end < v_service_start
    then 0 else round(v_rate *
      (v_elapsed_end - v_service_start + 1) / v_cycle_days, 2) end;
  return jsonb_build_object(
    'profileId', v_profile.id,
    'joiningDate', v_profile."joiningDate",
    'leavingDate', v_profile."leavingDate",
    'cycleStartDay', v_profile."cycleStartDay",
    'accrualMode', v_profile."accrualMode",
    'dueAfterCycleEndDays', v_profile."dueAfterCycleEndDays",
    'cycleStart', v_start, 'cycleEnd', v_end,
    'accrualMonth', case when v_profile."accrualMode" = 'dailySplit'
      then null else p_month end,
    'dueDate', v_end + v_profile."dueAfterCycleEndDays",
    'monthlyRate', v_rate, 'cycleDays', v_cycle_days,
    'serviceDays', v_service_days,
    'serviceStart', case when v_service_days > 0 then v_service_start end,
    'serviceEnd', case when v_service_days > 0 then v_service_end end,
    'grossSalary', v_gross, 'accruedTillDate', v_accrued,
    'rates', coalesce((select jsonb_agg(jsonb_build_object(
        'monthlyAmount', r."monthlyAmount",
        'effectiveFrom', r."effectiveFrom", 'note', r.note)
        order by r."effectiveFrom")
        from public.employee_salary_rates r
       where r."profileId" = v_profile.id), '[]'::jsonb));
end $$;
revoke all on function private.employee_salary_cycle(uuid,text,text)
  from public, anon, authenticated;

-- Generate the salary bill(s) for one cycle, idempotent by
-- profile+cycle start. Default: one bill, expense recognised in the
-- cycle-start month, service period = cycle, due after cycle end.
-- Daily-split: one bill per calendar month portion. Advance
-- deduction then links to the (first) bill; payment is net.
create or replace function public.generate_employee_salary_bill(
  p_shop_id uuid, p_allowance_id text, p_month text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_emp public.employee_allowances%rowtype;
  v_cycle jsonb; v_vendor text; v_bill text; v_bills jsonb := '[]'::jsonb;
  v_start date; v_end date; v_gross numeric; v_mode text;
  v_part_start date; v_part_end date; v_part_amount numeric;
  v_cursor date; v_month_end date; v_existing integer;
begin
  perform private.balance_sheet_admin(p_shop_id);
  select * into v_emp from public.employee_allowances
   where id = p_allowance_id and "shopId" = p_shop_id;
  if not found then
    raise exception 'Employee not found in this shop.' using errcode='22023';
  end if;
  v_cycle := private.employee_salary_cycle(p_shop_id, p_allowance_id, p_month);
  if v_cycle is null then
    raise exception 'Set the employee salary cycle profile first.'
      using errcode='22023';
  end if;
  v_gross := (v_cycle->>'grossSalary')::numeric;
  if v_gross is null then
    raise exception 'Set a salary amount effective on or before cycle start first. No amount is assumed.'
      using errcode='22023';
  end if;
  v_start := (v_cycle->>'cycleStart')::date;
  v_end := (v_cycle->>'cycleEnd')::date;
  v_mode := v_cycle->>'accrualMode';
  select id into v_vendor from public.vendors
   where "shopId" = p_shop_id and lower(name) = lower(v_emp."employeeName")
   limit 1;
  if v_vendor is null then
    v_vendor := 'salary-vendor:' || p_allowance_id;
    insert into public.vendors (id,"shopId",name,"isActive")
    values (v_vendor,p_shop_id,v_emp."employeeName",true)
    on conflict (id) do nothing;
  end if;
  if v_mode = 'dailySplit' then
    v_cursor := (v_cycle->>'serviceStart')::date;
    while v_cursor is not null and v_cursor <= (v_cycle->>'serviceEnd')::date loop
      v_month_end := (date_trunc('month', v_cursor)
                      + interval '1 month - 1 day')::date;
      v_part_start := v_cursor;
      v_part_end := least(v_month_end, (v_cycle->>'serviceEnd')::date);
      v_part_amount := round((v_cycle->>'monthlyRate')::numeric
        * (v_part_end - v_part_start + 1)
        / (v_cycle->>'cycleDays')::integer, 2);
      v_bill := 'salary-bill:' || p_allowance_id || ':' || v_start::text
                || ':' || to_char(v_part_start,'YYYY-MM');
      insert into public.bills
        (id,"shopId","vendorId",kind,category,description,amount,
         "amountPaid","billDate","dueDate",status,"expenseDate",
         "servicePeriodStart","servicePeriodEnd")
      values (v_bill,p_shop_id,v_vendor,'expense','Salary',
        v_emp."employeeName" || ' salary ' || v_start::text
          || ' to ' || v_end::text || ' ('
          || to_char(v_part_start,'YYYY-MM') || ' portion)',
        v_part_amount,0,v_part_end::timestamptz,
        (v_cycle->>'dueDate')::timestamptz,'unpaid',v_part_end,
        v_part_start,v_part_end)
      on conflict (id) do nothing;
      get diagnostics v_existing = row_count;
      v_bills := v_bills || jsonb_build_array(jsonb_build_object(
        'id',v_bill,'amount',v_part_amount,
        'expenseMonth',to_char(v_part_start,'YYYY-MM'),
        'created',v_existing > 0));
      v_cursor := v_part_end + 1;
    end loop;
  else
    v_bill := 'salary-bill:' || p_allowance_id || ':' || v_start::text;
    insert into public.bills
      (id,"shopId","vendorId",kind,category,description,amount,
       "amountPaid","billDate","dueDate",status,"expenseDate",
       "servicePeriodStart","servicePeriodEnd")
    values (v_bill,p_shop_id,v_vendor,'expense','Salary',
      v_emp."employeeName" || ' salary ' || v_start::text
        || ' to ' || v_end::text,
      v_gross,0,
      ((date_trunc('month', v_start) + interval '1 month - 1 day')::date)::timestamptz,
      (v_cycle->>'dueDate')::timestamptz,'unpaid',
      (date_trunc('month', v_start) + interval '1 month - 1 day')::date,
      v_start,v_end)
    on conflict (id) do nothing;
    get diagnostics v_existing = row_count;
    v_bills := jsonb_build_array(jsonb_build_object(
      'id',v_bill,'amount',v_gross,'expenseMonth',p_month,
      'created',v_existing > 0));
  end if;
  return jsonb_build_object('status','applied','cycle',v_cycle,
    'bills',v_bills,'dueDate',v_cycle->>'dueDate');
end $$;
revoke all on function public.generate_employee_salary_bill(uuid,text,text)
  from public, anon;
grant execute on function public.generate_employee_salary_bill(uuid,text,text)
  to authenticated;

commit;
