-- Created by Muse (Sheru) — Muse SQL 26: Expense RPC sync compatibility
-- Status: Not run yet. Run after Muse SQL 25, before/with matching app build.
-- Fixes PGRST202 for queued record_expense/update_expense calls that omit
-- accrual args: public wrappers get defaults, legacy implementations move
-- to private (no ambiguous public overloads), accrual logic preserved.
-- Deleted expense edit still returns/raises from legacy and never recreates.
begin;

create or replace function private.record_expense_legacy(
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

create or replace function private.update_expense_legacy(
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

drop function if exists public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text);
drop function if exists public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean);

create or replace function public.record_expense(
  p_expense_id text, p_tx_id text, p_shop_id uuid, p_category text,
  p_description text, p_amount numeric, p_expense_date timestamptz,
  p_account_id text, p_vendor_id text default null, p_payment_date timestamptz default null,
  p_service_period_start date default null,
  p_service_period_end date default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_pay timestamptz;
begin
  perform private.validate_service_period(
    p_service_period_start, p_service_period_end);
  v_pay := coalesce(p_payment_date, p_expense_date, now());
  v_result := private.record_expense_legacy(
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
  p_account_id text default null, p_rev_tx_id text default null,
  p_new_tx_id text default null,
  p_vendor_id text default null, p_vendor_set boolean default false,
  p_payment_date timestamptz default null,
  p_service_period_start date default null,
  p_service_period_end date default null)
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
  v_result := private.update_expense_legacy(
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

revoke all on function private.record_expense_legacy(text, text, uuid, text, text, numeric, timestamptz, text, text) from public, anon, authenticated;
revoke all on function private.update_expense_legacy(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text, timestamptz, date, date) from public, anon;
revoke all on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean, timestamptz, date, date) from public, anon;
grant execute on function public.record_expense(text, text, uuid, text, text, numeric, timestamptz, text, text, timestamptz, date, date) to authenticated;
grant execute on function public.update_expense(text, uuid, text, text, numeric, timestamptz, text, text, text, text, boolean, timestamptz, date, date) to authenticated;

notify pgrst, 'reload schema';
commit;
