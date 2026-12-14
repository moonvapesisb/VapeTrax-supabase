-- Created by Muse (Sheru) — Muse SQL 18: Admin non-cash customer credit waiver / write-off
-- Status: Applied live 14 Dec 2026.
-- =====================================================================
-- Credit Waiver / Write-off (user, 14 Dec 2026): admin can waive part
-- or all of a customer's credit balance (first use: Sabtain Barakahu
-- November Rs 36, balance Rs 1,116 -> Rs 1,080; December overuse
-- Rs 1,080 unchanged) with ABSOLUTELY no cash/online/Askari/finance
-- account effect, because accounts are reconciled. A waiver is never
-- a fake cash/online payment.
--
-- Posting (one atomic RPC transaction):
--   * credit_waivers row (admin-only history, status/revision/audit)
--   * credits ledger row transactionType='waiver', paymentMethod and
--     accountId NULL, visible in Customer Ledger / credit history
--   * customers.creditBalance decreases by the waived amount
--   * expenses row category='Credit Waiver', paidFromAccountId NULL,
--     creditWaiverId set: non-cash operating expense in P&L and in
--     the daily-report expense list on the waiver date
--   * NO finance_transactions row, NO finance_accounts balance change,
--     NO sale, NO stock/inventory change, NO history deletion.
-- Cash equivalents and day-end cash reconciliation therefore cannot
-- move: both read finance accounts/transactions only.
--
-- Edit/reverse/delete are admin-only, snapshot before-rows into
-- private.deleted_rows, and restore/adjust the customer balance and
-- the credits/expense rows together. Cashier: no UI tab, waiver table
-- hidden by RLS, RPCs refuse, and direct API inserts of waiver credit
-- rows / Credit Waiver expenses are blocked by guard triggers.
-- Additive and rerun-safe. Run after Muse SQL 16 and 17.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.is_cashier()') is null
     or to_regclass('public.customers') is null
     or to_regclass('public.credits') is null
     or to_regclass('public.expenses') is null then
    raise exception 'apply earlier security + finance migrations first';
  end if;
end $$;

-- credits.transactionType gains 'waiver' (given / taken / waiver).
do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.credits'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%transactionType%'
  loop
    execute format('alter table public.credits drop constraint %I', v_name);
  end loop;
  alter table public.credits
    add constraint credits_transaction_type_check
    check ("transactionType" is null
           or "transactionType" in ('given', 'taken', 'waiver'));
end $$;

alter table public.expenses
  add column if not exists "creditWaiverId" text;
create index if not exists expenses_credit_waiver_idx
  on public.expenses ("creditWaiverId") where "creditWaiverId" is not null;

create table if not exists public.credit_waivers (
  id              text primary key,
  "shopId"        uuid not null references auth.users(id),
  "customerId"    text not null,
  "customerName"  text,
  amount          numeric not null check (amount > 0 and amount = trunc(amount)),
  reason          text not null check (btrim(reason) <> ''),
  status          text not null default 'posted' check (status in ('posted','reversed')),
  revision        integer not null default 1,
  "creditId"      text,
  "expenseId"     text,
  "balanceBefore" numeric,
  "balanceAfter"  numeric,
  "actorName"     text,
  "actorRole"     text,
  "createdBy"     text,
  "occurredAt"    timestamptz not null default now(),
  "reversedBy"    text,
  "reversedByName" text,
  "reversedAt"    timestamptz,
  "reverseReason" text,
  "createdAt"     timestamptz not null default now(),
  "updatedAt"     timestamptz not null default now()
);
create index if not exists credit_waivers_shop_date_idx
  on public.credit_waivers ("shopId", "occurredAt" desc);
create index if not exists credit_waivers_shop_customer_idx
  on public.credit_waivers ("shopId", "customerId", status);

alter table public.credit_waivers enable row level security;
drop policy if exists credit_waivers_select on public.credit_waivers;
create policy credit_waivers_select on public.credit_waivers
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
  );
revoke all on table public.credit_waivers from public, anon;
grant select on table public.credit_waivers to authenticated;

-- Direct-write guards. Waiver rows are written only by the RPCs below
-- (security definer, so current_user is the owner, not 'authenticated').
-- SECURITY INVOKER on purpose: current_user must be 'authenticated'
-- for a direct API insert, and the owner inside the waiver RPCs.
create or replace function private.guard_credit_waiver_credit_row()
returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(new."transactionType", '') = 'waiver'
     and current_user in ('authenticated', 'anon', 'service_role') then
    raise exception 'Credit waiver entries can only be created by the shop admin from Manage Credit > Waive / Write-off.'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function private.guard_credit_waiver_credit_row() from public, anon, authenticated;
drop trigger if exists credits_waiver_guard on public.credits;
create trigger credits_waiver_guard
  before insert on public.credits
  for each row execute function private.guard_credit_waiver_credit_row();

create or replace function private.guard_credit_waiver_expense()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if (new."creditWaiverId" is not null
        or lower(coalesce(new.category, '')) = 'credit waiver')
       and current_user in ('authenticated', 'anon', 'service_role') then
      raise exception 'Credit Waiver expenses are created only by Manage Credit > Waive / Write-off (admin).'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if (old."creditWaiverId" is not null
      or (tg_op = 'UPDATE' and new."creditWaiverId" is not null)
      or lower(coalesce(old.category, '')) = 'credit waiver')
     and coalesce(current_setting('app.credit_waiver_reversal', true), '') <> '1' then
    raise exception 'This is a non-cash Credit Waiver expense. Edit, reverse or delete the waiver from Manage Credit > Waive / Write-off so the customer balance reverses with it. No cash/account is affected.'
      using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_credit_waiver_expense() from public, anon, authenticated;
drop trigger if exists expenses_credit_waiver_guard on public.expenses;
create trigger expenses_credit_waiver_guard
  before insert or update or delete on public.expenses
  for each row execute function private.guard_credit_waiver_expense();

create or replace function private.credit_waiver_admin(p_shop uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop) then
    raise exception 'Only the shop admin/owner can waive customer credit. Cashiers cannot waive credit.'
      using errcode = '42501';
  end if;
end $$;
revoke all on function private.credit_waiver_admin(uuid) from public, anon, authenticated;

create or replace function private.credit_waiver_validate(
  p_amount numeric, p_reason text, p_occurred_at timestamptz)
returns void language plpgsql stable set search_path = '' as $$
begin
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Waiver amount must be a whole number of rupees greater than zero.'
      using errcode = '22023';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'A reason is required for a credit waiver.' using errcode = '22023';
  end if;
  if p_occurred_at is not null and p_occurred_at > now() + interval '1 day' then
    raise exception 'Waiver date cannot be in the future.' using errcode = '22023';
  end if;
end $$;
revoke all on function private.credit_waiver_validate(numeric, text, timestamptz)
  from public, anon, authenticated;

-- Post/refresh the credits + expense rows for a waiver. Never touches
-- finance_transactions or finance_accounts.
create or replace function private.credit_waiver_post_rows(
  p_row public.credit_waivers, p_actor_name text, p_actor_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_desc text := 'Credit waived / written off — ' || p_row.reason
    || ' (non-cash, no cash/account effect)';
begin
  insert into public.credits (
    id, "shopId", "creditType", "customerId", "transactionType", amount,
    description, "paymentMethod", "accountId",
    "actorName", "actorRole", "createdBy", "createdAt", "createdAtClient")
  values (
    p_row."creditId", p_row."shopId", 'customer', p_row."customerId",
    'waiver', p_row.amount, v_desc, null, null,
    p_actor_name, 'admin', p_actor_id::text,
    p_row."occurredAt", p_row."occurredAt")
  on conflict (id) do update set
    amount = excluded.amount,
    description = excluded.description,
    "createdAt" = excluded."createdAt",
    "createdAtClient" = excluded."createdAtClient";

  perform set_config('app.credit_waiver_reversal', '1', true);
  insert into public.expenses (
    id, "shopId", category, description, amount, "expenseDate",
    "paidFromAccountId", "vendorId", "creditWaiverId",
    "createdAtClient", "createdAt", "updatedAt",
    "actorName", "actorRole", "createdBy")
  values (
    p_row."expenseId", p_row."shopId", 'Credit Waiver',
    'Credit waiver — ' || coalesce(p_row."customerName", 'Customer')
      || ': ' || p_row.reason || ' (non-cash write-off, no account effect)',
    p_row.amount, p_row."occurredAt",
    null, null, p_row.id,
    to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    now(), now(), p_actor_name, 'admin', p_actor_id::text)
  on conflict (id) do update set
    amount = excluded.amount,
    description = excluded.description,
    "expenseDate" = excluded."expenseDate",
    "paidFromAccountId" = null,
    "creditWaiverId" = excluded."creditWaiverId",
    "updatedAt" = now();
  perform set_config('app.credit_waiver_reversal', '', true);
end $$;
revoke all on function private.credit_waiver_post_rows(public.credit_waivers, text, uuid)
  from public, anon, authenticated;

-- Remove the credits + expense rows (reverse/delete), with snapshots.
create or replace function private.credit_waiver_remove_rows(
  p_row public.credit_waivers, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_credit public.credits%rowtype; v_expense public.expenses%rowtype;
begin
  select * into v_credit from public.credits where id = p_row."creditId";
  if found then
    insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
    values ('credits', v_credit.id, p_row."shopId", to_jsonb(v_credit),
            auth.uid(), coalesce(p_reason, 'credit waiver reversed'));
    delete from public.credits where id = p_row."creditId";
  end if;
  select * into v_expense from public.expenses where id = p_row."expenseId";
  if found then
    insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
    values ('expenses', v_expense.id, p_row."shopId", to_jsonb(v_expense),
            auth.uid(), coalesce(p_reason, 'credit waiver reversed'));
    perform set_config('app.credit_waiver_reversal', '1', true);
    delete from public.expenses where id = p_row."expenseId";
    perform set_config('app.credit_waiver_reversal', '', true);
  end if;
end $$;
revoke all on function private.credit_waiver_remove_rows(public.credit_waivers, text)
  from public, anon, authenticated;

create or replace function public.create_credit_waiver(
  p_id text, p_shop_id uuid, p_customer_id text, p_amount numeric,
  p_reason text, p_occurred_at timestamptz default now())
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_customer public.customers%rowtype;
  v_row public.credit_waivers%rowtype;
  v_actor_name text;
  v_balance numeric;
begin
  perform private.credit_waiver_admin(p_shop_id);
  perform private.credit_waiver_validate(p_amount, p_reason, p_occurred_at);
  if coalesce(btrim(p_id), '') = '' then
    raise exception 'Waiver id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.credit_waivers where id = p_id;
  if found then
    if v_row."shopId" <> p_shop_id then
      raise exception 'That waiver id belongs to another shop.' using errcode = '42501';
    end if;
    return jsonb_build_object('status','duplicate','creditWaiver',to_jsonb(v_row),
      'customerBalance', (select "creditBalance" from public.customers
                           where id = v_row."customerId" and "shopId" = p_shop_id));
  end if;
  select * into v_customer from public.customers
   where id = p_customer_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Customer not found in this shop.' using errcode = '22023';
  end if;
  v_balance := round(coalesce(v_customer."creditBalance", 0) * 100) / 100;
  if p_amount > v_balance then
    raise exception 'Waiver amount Rs % is more than %''s credit balance Rs %.',
      p_amount, v_customer.name, v_balance using errcode = '22023';
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  insert into public.credit_waivers (
    id, "shopId", "customerId", "customerName", amount, reason, status,
    revision, "creditId", "expenseId", "balanceBefore", "balanceAfter",
    "actorName", "actorRole", "createdBy", "occurredAt")
  values (
    p_id, p_shop_id, p_customer_id, v_customer.name, p_amount,
    btrim(p_reason), 'posted', 1,
    'waiver:' || p_id, 'waiver-exp:' || p_id,
    v_balance, round((v_balance - p_amount) * 100) / 100,
    v_actor_name, 'admin', auth.uid()::text, coalesce(p_occurred_at, now()))
  returning * into v_row;
  perform private.credit_waiver_post_rows(v_row, v_actor_name, auth.uid());
  update public.customers
     set "creditBalance" = v_row."balanceAfter", "updatedAt" = now()
   where id = p_customer_id and "shopId" = p_shop_id;
  return jsonb_build_object('status','applied','creditWaiver',to_jsonb(v_row),
    'customerBalance', v_row."balanceAfter");
end $$;
revoke all on function public.create_credit_waiver(text, uuid, text, numeric, text, timestamptz)
  from public, anon;
grant execute on function public.create_credit_waiver(text, uuid, text, numeric, text, timestamptz)
  to authenticated;

create or replace function public.update_credit_waiver(
  p_id text, p_shop_id uuid, p_amount numeric,
  p_reason text, p_occurred_at timestamptz default now())
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.credit_waivers%rowtype;
  v_row public.credit_waivers%rowtype;
  v_customer public.customers%rowtype;
  v_actor_name text;
  v_balance numeric;
  v_new_balance numeric;
begin
  perform private.credit_waiver_admin(p_shop_id);
  perform private.credit_waiver_validate(p_amount, p_reason, p_occurred_at);
  select * into v_old from public.credit_waivers
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Credit waiver not found.' using errcode = '22023'; end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed credit waiver cannot be edited. Add a new waiver instead.'
      using errcode = '22023';
  end if;
  select * into v_customer from public.customers
   where id = v_old."customerId" and "shopId" = p_shop_id for update;
  if not found then raise exception 'Customer not found in this shop.' using errcode = '22023'; end if;
  v_balance := round(coalesce(v_customer."creditBalance", 0) * 100) / 100;
  -- Balance available to this waiver = current balance + its old amount.
  if p_amount > v_balance + v_old.amount then
    raise exception 'Waiver amount Rs % is more than %''s credit balance Rs % plus this waiver''s current Rs %.',
      p_amount, v_customer.name, v_balance, v_old.amount using errcode = '22023';
  end if;
  v_new_balance := round((v_balance + v_old.amount - p_amount) * 100) / 100;
  select username into v_actor_name from public.profiles where id = auth.uid();
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
  values ('credit_waivers', v_old.id, p_shop_id, to_jsonb(v_old), auth.uid(),
          'before credit waiver edit');
  update public.credit_waivers set
    amount = p_amount, reason = btrim(p_reason),
    "customerName" = v_customer.name,
    "balanceBefore" = round((v_balance + v_old.amount) * 100) / 100,
    "balanceAfter" = v_new_balance,
    "occurredAt" = coalesce(p_occurred_at, "occurredAt"),
    revision = revision + 1, "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.credit_waiver_post_rows(v_row, v_actor_name, auth.uid());
  update public.customers
     set "creditBalance" = v_new_balance, "updatedAt" = now()
   where id = v_old."customerId" and "shopId" = p_shop_id;
  return jsonb_build_object('status','applied','creditWaiver',to_jsonb(v_row),
    'customerBalance', v_new_balance);
end $$;
revoke all on function public.update_credit_waiver(text, uuid, numeric, text, timestamptz)
  from public, anon;
grant execute on function public.update_credit_waiver(text, uuid, numeric, text, timestamptz)
  to authenticated;

create or replace function public.reverse_credit_waiver(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.credit_waivers%rowtype;
  v_actor_name text;
  v_balance numeric;
begin
  perform private.credit_waiver_admin(p_shop_id);
  select * into v_row from public.credit_waivers
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Credit waiver not found.' using errcode = '22023'; end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','creditWaiver',to_jsonb(v_row),
      'customerBalance', (select "creditBalance" from public.customers
                           where id = v_row."customerId" and "shopId" = p_shop_id));
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
  values ('credit_waivers', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')), ''), 'credit waiver reversed'));
  perform private.credit_waiver_remove_rows(v_row,
    coalesce(nullif(btrim(coalesce(p_reason,'')), ''), 'credit waiver reversed'));
  update public.customers
     set "creditBalance" = round((coalesce("creditBalance", 0) + v_row.amount) * 100) / 100,
         "updatedAt" = now()
   where id = v_row."customerId" and "shopId" = p_shop_id
  returning "creditBalance" into v_balance;
  update public.credit_waivers set
    status = 'reversed', "reversedBy" = auth.uid()::text,
    "reversedByName" = v_actor_name, "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')), ''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','creditWaiver',to_jsonb(v_row),
    'customerBalance', v_balance);
end $$;
revoke all on function public.reverse_credit_waiver(text, uuid, text) from public, anon;
grant execute on function public.reverse_credit_waiver(text, uuid, text) to authenticated;

create or replace function public.delete_credit_waiver(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.credit_waivers%rowtype;
  v_balance numeric;
begin
  perform private.credit_waiver_admin(p_shop_id);
  select * into v_row from public.credit_waivers
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row.status = 'posted' then
    perform private.credit_waiver_remove_rows(v_row,
      coalesce(nullif(btrim(coalesce(p_reason,'')), ''), 'credit waiver deleted'));
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance", 0) + v_row.amount) * 100) / 100,
           "updatedAt" = now()
     where id = v_row."customerId" and "shopId" = p_shop_id
    returning "creditBalance" into v_balance;
  else
    select "creditBalance" into v_balance from public.customers
     where id = v_row."customerId" and "shopId" = p_shop_id;
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
  values ('credit_waivers', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')), ''), 'credit waiver deleted'));
  delete from public.credit_waivers where id = p_id;
  return jsonb_build_object('status','applied','customerBalance', v_balance);
end $$;
revoke all on function public.delete_credit_waiver(text, uuid, text) from public, anon;
grant execute on function public.delete_credit_waiver(text, uuid, text) to authenticated;

-- The old manual-credit delete must never delete a waiver ledger row:
-- its delta math would move the balance the wrong way and leave the
-- waiver expense behind. Refuse and point at the waiver flow. Body is
-- Muse SQL 6 otherwise unchanged.
create or replace function public.delete_credit_entry(
  p_credit_id text,
  p_shop_id uuid,
  p_tx_id text default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_credit public.credits%rowtype;
  v_delta numeric;
  v_tx public.finance_transactions%rowtype;
  v_actor_name text; v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete credit entries.' using errcode = '42501';
  end if;
  select * into v_credit from public.credits
   where id = p_credit_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'creditId', p_credit_id);
  end if;
  if v_credit."transactionType" = 'waiver' then
    raise exception 'This is a credit waiver entry. Reverse or delete it from Manage Credit > Waive / Write-off so the customer balance and Credit Waiver expense reverse together. No cash/account is affected.'
      using errcode = '22023';
  end if;

  v_delta := case when v_credit."transactionType" = 'taken'
                  then -abs(v_credit.amount) else abs(v_credit.amount) end;
  if v_credit."customerId" is not null then
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance", 0) - v_delta) * 100) / 100,
           "updatedAt" = now()
     where id = v_credit."customerId" and "shopId" = p_shop_id;
  end if;

  select * into v_tx from public.finance_transactions
   where "referenceType" = 'credit' and "referenceId" = p_credit_id
     and "shopId" = p_shop_id
   order by "createdAt" limit 1;
  if found and not exists (
    select 1 from public.finance_transactions
     where "referenceType" = 'adjustment' and "referenceId" = v_tx.id
  ) then
    select p.username, p.role into v_actor_name, v_actor_role
      from public.profiles p where p.id = v_uid;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      description, notes, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
    ) values (
      coalesce(nullif(btrim(coalesce(p_tx_id, '')), ''), 'cred-del:' || p_credit_id),
      p_shop_id, v_tx."ownerShopId", v_tx."accountId", 'adjustment',
      case when v_tx.direction = 'in' then 'out' else 'in' end, v_tx.amount,
      'Adjustment (credit entry deleted): ' || coalesce(v_tx.description, v_tx.id),
      'Admin deleted credit entry ' || p_credit_id,
      v_tx.id, 'adjustment',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, now(), now(), now()
    ) on conflict (id) do nothing;
  end if;

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('credits', v_credit.id, p_shop_id, to_jsonb(v_credit), v_uid,
          private.client_build(), 'credit entry delete');
  delete from public.credits where id = p_credit_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'creditId', p_credit_id);
end $$;
revoke all on function public.delete_credit_entry(text, uuid, text) from public, anon;
grant execute on function public.delete_credit_entry(text, uuid, text) to authenticated;

commit;
