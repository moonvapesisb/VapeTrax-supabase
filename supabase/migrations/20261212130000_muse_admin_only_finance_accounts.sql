-- Created by Muse (Sheru) — Muse SQL 13
-- Status: NOT RUN YET. Run in Supabase before deploying the matching app build.
-- Owner/admin-only finance accounts (Askari bank accounts by default).
-- Additive and rerun-safe: rerunning never overwrites an access scope an
-- admin has already chosen (backfill only fills null/invalid values).
-- Cashiers must not see adminOnly accounts or balances anywhere, and cannot
-- use them in exchange/transfer/payout/expense/bill payment/credit payment/
-- sale allocation. Admin behaviour and totals are unchanged.

begin;

-- 1. Column + backfill ------------------------------------------------------
alter table public.finance_accounts
  add column if not exists "accessScope" text;

update public.finance_accounts
   set "accessScope" = case
     when type in ('shopCash', 'primaryOnline') then 'allStaff'
     when coalesce(name, '') ~* '(askari|askeri)'
       or coalesce("bankName", '') ~* '(askari|askeri)' then 'adminOnly'
     else 'allStaff'
   end
 where "accessScope" is null
    or "accessScope" not in ('allStaff', 'adminOnly');

-- System accounts can never be owner-only: cashiers need Shop Cash and
-- Primary Online for sales and day-end counting.
update public.finance_accounts
   set "accessScope" = 'allStaff'
 where type in ('shopCash', 'primaryOnline')
   and "accessScope" <> 'allStaff';

alter table public.finance_accounts
  alter column "accessScope" set default 'allStaff';
alter table public.finance_accounts
  alter column "accessScope" set not null;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'finance_accounts_access_scope_check'
       and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_access_scope_check
      check ("accessScope" in ('allStaff', 'adminOnly'));
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'finance_accounts_system_access_check'
       and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_system_access_check
      check (type not in ('shopCash', 'primaryOnline') or "accessScope" = 'allStaff');
  end if;
end $$;

create index if not exists finance_accounts_owner_access_idx
  on public.finance_accounts ("ownerShopId", "accessScope")
  where not "isArchived";

-- Guard: keep class/share/access fixed for system accounts even for older
-- code that does not supply them.
create or replace function private.finance_account_class_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type = 'shopCash' then
    new."accountClass" := 'cash';
    new."shareScope" := 'shopOnly';
    new."accessScope" := 'allStaff';
  elsif new.type = 'primaryOnline' then
    new."accountClass" := 'online';
    new."shareScope" := 'shopOnly';
    new."accessScope" := 'allStaff';
  end if;
  if new."accessScope" is null
     or new."accessScope" not in ('allStaff', 'adminOnly') then
    new."accessScope" := case
      when coalesce(new.name, '') ~* '(askari|askeri)'
        or coalesce(new."bankName", '') ~* '(askari|askeri)' then 'adminOnly'
      else 'allStaff' end;
  end if;
  return new;
end;
$$;

drop trigger if exists finance_accounts_class_guard on public.finance_accounts;
create trigger finance_accounts_class_guard
  before insert or update of type, "accountClass", "shareScope", "accessScope", name, "bankName"
  on public.finance_accounts
  for each row execute function private.finance_account_class_guard();

-- New shops: system accounts are all-staff.
create or replace function private.ensure_shop_finance_accounts(p_shop uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_shop is null then
    return;
  end if;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope",
    "accessScope", balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt"
  )
  values (
    pg_catalog.gen_random_uuid()::text, p_shop, p_shop, 'Shop Cash', 'shopCash',
    'cash', 'shopOnly', 'allStaff', 0, false, false, now(), now()
  )
  on conflict ("ownerShopId") where (type = 'shopCash' and not "isArchived") do nothing;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope",
    "accessScope", balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt"
  )
  values (
    pg_catalog.gen_random_uuid()::text, p_shop, p_shop, 'Primary Online', 'primaryOnline',
    'online', 'shopOnly', 'allStaff', 0, false, false, now(), now()
  )
  on conflict ("ownerShopId") where (type = 'primaryOnline' and not "isArchived") do nothing;
end;
$$;

-- 2. RLS: cashier sees only own Shop Cash; admin own all + shared linked ----
-- Security-definer so RLS policies can test access scope of accounts the
-- cashier cannot select directly (e.g. shared all-staff online account).
create or replace function private.finance_account_is_all_staff(p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.finance_accounts a
     where a.id = p_id and a."accessScope" = 'allStaff'
  );
$$;
revoke all on function private.finance_account_is_all_staff(text)
  from public, anon;
grant execute on function private.finance_account_is_all_staff(text)
  to authenticated;


select private.drop_all_policies('public', 'finance_accounts');
create policy finance_accounts_select on public.finance_accounts
  for select to authenticated
  using (
    (
      private.is_shop_member("ownerShopId")
      and (
        not private.is_cashier()
        or (type = 'shopCash' and "accessScope" = 'allStaff')
      )
    )
    or (
      not private.is_cashier()
      and type = 'secondaryBank'
      and "shareScope" = 'sharedLinked'
      and private.are_shops_directly_linked((select auth.uid()), "ownerShopId")
    )
  );

select private.drop_all_policies('public', 'finance_transactions');
create policy finance_transactions_select on public.finance_transactions
  for select to authenticated
  using (
    (
      private.is_shop_member("ownerShopId")
      and (
        not private.is_cashier()
        or exists (
          select 1 from public.finance_accounts a
           where a.id = finance_transactions."accountId"
             and a.type = 'shopCash' and a."accessScope" = 'allStaff'
        )
      )
    )
    or (
      not private.is_cashier()
      and private.are_shops_directly_linked((select auth.uid()), "ownerShopId")
      and exists (
        select 1 from public.finance_accounts a
         where a.id = finance_transactions."accountId" and a.type = 'secondaryBank'
           and a."shareScope" = 'sharedLinked'
      )
    )
  );

-- Historical reconciliation/exchange rows that touch an owner-only account
-- stay admin-visible and are hidden from cashiers.
do $$
begin
  if to_regclass('public.cash_reconciliations') is not null then
    perform private.drop_all_policies('public', 'cash_reconciliations');
    create policy cash_reconciliations_select on public.cash_reconciliations
      for select to authenticated
      using (
        private.is_shop_member("shopId")
        and (
          not private.is_cashier()
          or private.finance_account_is_all_staff(cash_reconciliations."accountId")
        )
      );
  end if;
  if to_regclass('public.customer_cash_exchanges') is not null then
    perform private.drop_all_policies('public', 'customer_cash_exchanges');
    create policy customer_cash_exchanges_select on public.customer_cash_exchanges
      for select to authenticated
      using (
        private.is_shop_member("shopId")
        and (
          not private.is_cashier()
          or (
            private.finance_account_is_all_staff(customer_cash_exchanges."cashAccountId")
            and private.finance_account_is_all_staff(customer_cash_exchanges."onlineAccountId")
          )
        )
      );
  end if;
end $$;

-- 3. Write guards -----------------------------------------------------------
-- Explicit owner-only block in the shared write check (cashier rule was
-- already Shop-Cash-only; this gives a clear error and covers shared rows).
create or replace function private.finance_check_write_account(
  p_shop uuid, p_account_id text
)
returns public.finance_accounts
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_acc public.finance_accounts%rowtype;
begin
  select * into v_acc
    from public.finance_accounts
   where id = p_account_id and not "isArchived";
  if not found then
    raise exception 'Account not found or archived.' using errcode = '22023';
  end if;

  if private.is_cashier() and v_acc."accessScope" = 'adminOnly' then
    raise exception 'This account is owner/admin only. Cashiers cannot use it.'
      using errcode = '42501';
  end if;

  if v_acc."ownerShopId" = p_shop then
    if private.is_cashier() and v_acc.type <> 'shopCash' then
      raise exception 'Cashiers can only use Shop Cash. Ask admin for other accounts.'
        using errcode = '42501';
    end if;
    return v_acc;
  end if;

  -- Cross-shop writes are admin-only and only for shared/linked accounts.
  if private.is_cashier() then
    raise exception 'Cashiers can only use Shop Cash. Ask admin for other accounts.'
      using errcode = '42501';
  end if;
  if v_acc.type <> 'secondaryBank' or v_acc."shareScope" <> 'sharedLinked' then
    raise exception 'This account belongs to another shop and is not shared/linked.'
      using errcode = '42501';
  end if;
  if not private.are_shops_directly_linked((select auth.uid()), v_acc."ownerShopId") then
    raise exception 'You do not have access to this account.' using errcode = '42501';
  end if;
  return v_acc;
end;
$$;
revoke all on function private.finance_check_write_account(uuid, text)
  from public, anon, authenticated;

-- Central guard: every money movement lands in finance_transactions, so a
-- cashier can never post to (or from) an owner-only account through any
-- RPC — exchange, transfer, payout, expense, bill payment, credit payment
-- or sale online allocation. Service-role/admin postings are unaffected
-- (is_cashier() is false without a cashier auth user).
create or replace function private.finance_tx_admin_only_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.is_cashier() and exists (
    select 1 from public.finance_accounts a
     where a.id in (new."accountId", new."counterpartyAccountId")
       and a."accessScope" = 'adminOnly'
  ) then
    raise exception 'This account is owner/admin only. Cashiers cannot use it.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.finance_tx_admin_only_guard()
  from public, anon, authenticated;

drop trigger if exists finance_transactions_admin_only_guard
  on public.finance_transactions;
create trigger finance_transactions_admin_only_guard
  before insert on public.finance_transactions
  for each row execute function private.finance_tx_admin_only_guard();

-- Same guard for rows that reference an account directly.
create or replace function private.finance_account_ref_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_id text;
begin
  -- Column name arrives as trigger argument (record fields differ per table).
  v_account_id := to_jsonb(new) ->> tg_argv[0];
  if v_account_id is not null and private.is_cashier() and exists (
    select 1 from public.finance_accounts a
     where a.id = v_account_id and a."accessScope" = 'adminOnly'
  ) then
    raise exception 'This account is owner/admin only. Cashiers cannot use it.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.finance_account_ref_guard()
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'expenses'
                and column_name = 'paidFromAccountId') then
    drop trigger if exists expenses_admin_only_account_guard on public.expenses;
    create trigger expenses_admin_only_account_guard
      before insert or update of "paidFromAccountId" on public.expenses
      for each row execute function private.finance_account_ref_guard('paidFromAccountId');
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'credits'
                and column_name = 'accountId') then
    drop trigger if exists credits_admin_only_account_guard on public.credits;
    create trigger credits_admin_only_account_guard
      before insert or update of "accountId" on public.credits
      for each row execute function private.finance_account_ref_guard('accountId');
  end if;
  if to_regclass('public.bill_payments') is not null then
    drop trigger if exists bill_payments_admin_only_account_guard
      on public.bill_payments;
    create trigger bill_payments_admin_only_account_guard
      before insert or update of "paidFromAccountId" on public.bill_payments
      for each row execute function private.finance_account_ref_guard('paidFromAccountId');
  end if;
end $$;

-- Redact owner-account names from cashier-facing text (breakdown items).
create or replace function private.redact_owner_account_text(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out text := p_text;
  v_name text;
begin
  if p_text is null or not private.is_cashier() then
    return p_text;
  end if;
  for v_name in
    select distinct name from public.finance_accounts
     where "accessScope" = 'adminOnly' and coalesce(name, '') <> ''
  loop
    v_out := replace(v_out, v_name, 'Owner account');
  end loop;
  v_out := regexp_replace(v_out, '(Askari|Askeri)( Bank)?( Barakahu| Hostel ?[Cc]ity)?',
                          'Owner account', 'gi');
  return v_out;
end;
$$;
revoke all on function private.redact_owner_account_text(text)
  from public, anon, authenticated;

-- 4. Create/edit account RPCs with access scope ---------------------------
create or replace function public.create_finance_account_v3(
  p_id text,
  p_shop_id uuid,
  p_name text,
  p_type text,
  p_bank_name text default null,
  p_account_number text default null,
  p_opening_balance numeric default 0,
  p_opening_tx_id text default null,
  p_account_class text default 'online',
  p_share_scope text default 'shopOnly',
  p_access_scope text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_name       text := btrim(coalesce(p_name, ''));
  v_open       numeric := coalesce(p_opening_balance, 0);
  v_class      text := coalesce(nullif(btrim(coalesce(p_account_class, '')), ''), 'online');
  v_scope      text := coalesce(nullif(btrim(coalesce(p_share_scope, '')), ''), 'shopOnly');
  v_access     text := nullif(btrim(coalesce(p_access_scope, '')), '');
  v_direction  text;
  v_actor_name text;
  v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can create accounts.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_id), '') = '' then
    raise exception 'Account id is required.' using errcode = '22023';
  end if;
  if p_type <> 'secondaryBank' then
    raise exception 'Only secondary accounts can be created; Shop Cash and Primary Online already exist.'
      using errcode = '22023';
  end if;
  if v_name = '' then
    raise exception 'Account name is required.' using errcode = '22023';
  end if;
  if v_class not in ('cash', 'online', 'otherCurrentAsset', 'currentLiability') then
    raise exception 'Account class must be Cash, Online, Other Current Asset, or Current Liability.'
      using errcode = '22023';
  end if;
  if v_scope not in ('shopOnly', 'sharedLinked') then
    raise exception 'Share scope must be Only this shop or Shared with linked shop.'
      using errcode = '22023';
  end if;
  if v_access is not null and v_access not in ('allStaff', 'adminOnly') then
    raise exception 'Access must be All staff or Owner/Admin only.'
      using errcode = '22023';
  end if;
  v_access := coalesce(v_access, case
    when v_name ~* '(askari|askeri)'
      or coalesce(p_bank_name, '') ~* '(askari|askeri)' then 'adminOnly'
    else 'allStaff' end);
  if v_open = 'NaN'::numeric or abs(v_open) = 'Infinity'::numeric
     or v_open < 0 or v_open <> trunc(v_open) or v_open >= 1000000000000 then
    raise exception 'Opening balance/amount owed must be a whole number of rupees >= 0.'
      using errcode = '22023';
  end if;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope", "accessScope",
    "bankName", "accountNumber", balance, "isOverdrawn", "isArchived",
    "createdAt", "updatedAt"
  )
  values (
    p_id, p_shop_id, p_shop_id, v_name, 'secondaryBank', v_class, v_scope, v_access,
    nullif(btrim(coalesce(p_bank_name, '')), ''),
    nullif(btrim(coalesce(p_account_number, '')), ''),
    0, false, false, now(), now()
  )
  on conflict (id) do nothing;

  if not found then
    return jsonb_build_object('status', 'duplicate', 'id', p_id);
  end if;

  if v_open > 0 then
    v_direction := case when v_class = 'currentLiability' then 'out' else 'in' end;
    select p.username, p.role into v_actor_name, v_actor_role
      from public.profiles p where p.id = v_uid;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      description, "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt"
    )
    values (
      coalesce(nullif(btrim(coalesce(p_opening_tx_id, '')), ''), p_id || ':opening'),
      p_shop_id, p_shop_id, p_id, 'opening', v_direction, v_open,
      case when v_class = 'currentLiability'
        then 'Opening amount owed: ' || v_name
        else 'Opening balance: ' || v_name end,
      p_id, 'opening',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, now(), now(), now()
    )
    on conflict (id) do nothing;
  end if;

  return jsonb_build_object(
    'status', 'applied', 'id', p_id,
    'accountClass', v_class, 'shareScope', v_scope, 'accessScope', v_access
  );
end;
$$;

revoke all on function public.create_finance_account_v3(
  text, uuid, text, text, text, text, numeric, text, text, text, text)
  from public, anon;
grant execute on function public.create_finance_account_v3(
  text, uuid, text, text, text, text, numeric, text, text, text, text)
  to authenticated;

create or replace function public.update_finance_account_v3(
  p_id text,
  p_name text,
  p_bank_name text default null,
  p_account_number text default null,
  p_account_class text default null,
  p_share_scope text default null,
  p_access_scope text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_acc   public.finance_accounts%rowtype;
  v_name  text := btrim(coalesce(p_name, ''));
  v_class text;
  v_scope text;
  v_access text;
begin
  if v_name = '' then
    raise exception 'Account name is required.' using errcode = '22023';
  end if;
  select * into v_acc from public.finance_accounts where id = p_id for update;
  if not found then
    raise exception 'Finance account not found.' using errcode = '22023';
  end if;
  if not private.legacy_is_shop_admin(v_acc."ownerShopId") then
    raise exception 'Only the owning shop admin can edit this account.' using errcode = '42501';
  end if;

  v_class := coalesce(nullif(btrim(coalesce(p_account_class, '')), ''), v_acc."accountClass");
  v_scope := coalesce(nullif(btrim(coalesce(p_share_scope, '')), ''), v_acc."shareScope");
  v_access := coalesce(nullif(btrim(coalesce(p_access_scope, '')), ''), v_acc."accessScope");

  if v_class not in ('cash', 'online', 'otherCurrentAsset', 'currentLiability') then
    raise exception 'Account class must be Cash, Online, Other Current Asset, or Current Liability.'
      using errcode = '22023';
  end if;
  if v_scope not in ('shopOnly', 'sharedLinked') then
    raise exception 'Share scope must be Only this shop or Shared with linked shop.'
      using errcode = '22023';
  end if;
  if v_access not in ('allStaff', 'adminOnly') then
    raise exception 'Access must be All staff or Owner/Admin only.'
      using errcode = '22023';
  end if;
  if v_acc.type in ('shopCash', 'primaryOnline') and v_access = 'adminOnly' then
    raise exception 'Shop Cash and Primary Online must stay available to cashiers; they cannot be owner/admin only.'
      using errcode = '22023';
  end if;
  if v_acc.type = 'shopCash' and (v_class <> 'cash' or v_scope <> 'shopOnly') then
    raise exception 'Shop Cash classification and sharing are fixed.' using errcode = '22023';
  end if;
  if v_acc.type = 'primaryOnline' and (v_class <> 'online' or v_scope <> 'shopOnly') then
    raise exception 'Primary Online classification and sharing are fixed.' using errcode = '22023';
  end if;
  if v_class <> v_acc."accountClass"
     and (v_class = 'currentLiability' or v_acc."accountClass" = 'currentLiability')
     and v_acc.balance <> 0 then
    raise exception 'Settle this account to zero before changing it to or from Current Liability, so the balance sign is not corrupted.'
      using errcode = '22023';
  end if;

  update public.finance_accounts
     set name            = v_name,
         "bankName"      = nullif(btrim(coalesce(p_bank_name, '')), ''),
         "accountNumber" = nullif(btrim(coalesce(p_account_number, '')), ''),
         "accountClass"  = v_class,
         "shareScope"    = v_scope,
         "accessScope"   = v_access,
         "updatedAt"     = now()
   where id = p_id;

  return jsonb_build_object(
    'status', 'applied', 'id', p_id,
    'accountClass', v_class, 'shareScope', v_scope, 'accessScope', v_access
  );
end;
$$;

revoke all on function public.update_finance_account_v3(
  text, text, text, text, text, text, text) from public, anon;
grant execute on function public.update_finance_account_v3(
  text, text, text, text, text, text, text) to authenticated;

-- Older queued payloads keep working: v2 create infers owner-only for
-- Askari/Askeri names; v2 update preserves the stored access scope.
create or replace function public.create_finance_account_v2(
  p_id text,
  p_shop_id uuid,
  p_name text,
  p_type text,
  p_bank_name text default null,
  p_account_number text default null,
  p_opening_balance numeric default 0,
  p_opening_tx_id text default null,
  p_account_class text default 'online',
  p_share_scope text default 'shopOnly'
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.create_finance_account_v3(
    p_id, p_shop_id, p_name, p_type, p_bank_name, p_account_number,
    p_opening_balance, p_opening_tx_id, p_account_class, p_share_scope, null);
$$;
revoke all on function public.create_finance_account_v2(
  text, uuid, text, text, text, text, numeric, text, text, text)
  from public, anon;
grant execute on function public.create_finance_account_v2(
  text, uuid, text, text, text, text, numeric, text, text, text)
  to authenticated;

create or replace function public.update_finance_account_v2(
  p_id text,
  p_name text,
  p_bank_name text default null,
  p_account_number text default null,
  p_account_class text default null,
  p_share_scope text default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.update_finance_account_v3(
    p_id, p_name, p_bank_name, p_account_number,
    p_account_class, p_share_scope, null);
$$;
revoke all on function public.update_finance_account_v2(
  text, text, text, text, text, text) from public, anon;
grant execute on function public.update_finance_account_v2(
  text, text, text, text, text, text) to authenticated;

-- 5. Linked summary: admin-only already; add accessScope, totals unchanged -
create or replace function public.get_linked_shops_finance_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop uuid := private.transfer_shop_of_caller();
  v_result jsonb;
begin
  if v_shop is null then
    raise exception 'Only a shop admin can see linked shop finance.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(branch order by branch ->> 'shopName'), '[]'::jsonb)
    into v_result
    from (
      select jsonb_build_object(
        'shopId', other.shop,
        'shopName', private.transfer_shop_name(other.shop),
        'shopCashBalance', coalesce((select a.balance from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'shopCash' and not a."isArchived" limit 1), 0),
        'shopCashOverdrawn', coalesce((select a."isOverdrawn" from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'shopCash' and not a."isArchived" limit 1), false),
        'primaryOnlineBalance', coalesce((select a.balance from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), 0),
        'primaryOnlineName', coalesce((select a.name from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), 'Primary Online'),
        'primaryOnlineOverdrawn', coalesce((select a."isOverdrawn" from public.finance_accounts a
          where a."ownerShopId" = other.shop and a.type = 'primaryOnline' and not a."isArchived" limit 1), false),
        'accounts', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', a.id, 'name', a.name, 'type', a.type,
            'accountClass', a."accountClass", 'shareScope', a."shareScope", 'accessScope', a."accessScope",
            'counterpartyShopId', a."counterpartyShopId",
            'balance', a.balance,
            'isOverdrawn', case when a."accountClass" = 'currentLiability'
                                then a.balance > 0 else a.balance < 0 end)
            order by case a."accountClass" when 'cash' then 0 when 'online' then 1
                       when 'otherCurrentAsset' then 2 else 3 end, lower(a.name))
            from public.finance_accounts a
           where a."ownerShopId" = other.shop and not a."isArchived"
        ), '[]'::jsonb),
        'cashOnlineTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" in ('cash', 'online')), 0),
        'otherCurrentAssetTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'otherCurrentAsset'), 0),
        'currentLiabilityTotal', coalesce((select sum(abs(a.balance)) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'currentLiability'), 0)
      ) as branch
      from (
        select case when l."shopA" = v_shop then l."shopB" else l."shopA" end as shop
          from public.shop_links l
         where l."shopA" = v_shop or l."shopB" = v_shop
      ) other
    ) branches;
  return v_result;
end;
$$;

revoke all on function public.get_linked_shops_finance_summary()
  from public, anon;
grant execute on function public.get_linked_shops_finance_summary()
  to authenticated;

-- 6. Account Reconciliation: owner-only accounts hidden/blocked for cashier -
create or replace function private.recon_cash_account(p_shop uuid, p_account_id text)
returns public.finance_accounts
language plpgsql stable security definer set search_path = '' as $$
declare v_acc public.finance_accounts%rowtype;
begin
  if auth.uid() is null or not private.is_shop_member(p_shop) then
    raise exception 'Not a member of this shop.' using errcode = '42501';
  end if;
  if p_account_id is null then
    select * into v_acc from public.finance_accounts
     where "ownerShopId" = p_shop and type = 'shopCash' and not "isArchived"
     limit 1;
  else
    select * into v_acc from public.finance_accounts where id = p_account_id;
  end if;
  if not found or v_acc."isArchived" then
    raise exception 'Cash account not found or archived.' using errcode = '22023';
  end if;
  if v_acc."ownerShopId" <> p_shop then
    raise exception 'Cash reconciliation is for this shop''s own cash account.' using errcode = '42501';
  end if;
  if coalesce(v_acc."accountClass", case when v_acc.type = 'shopCash' then 'cash' else 'online' end) <> 'cash' then
    raise exception '% is not a Cash account. Pick a Cash-class account (online/bank reconciliation comes later).', v_acc.name
      using errcode = '22023';
  end if;
  if private.is_cashier() and v_acc."accessScope" = 'adminOnly' then
    raise exception 'This account is owner/admin only. Cashiers cannot use it.'
      using errcode = '42501';
  end if;
  if private.is_cashier() and v_acc.type <> 'shopCash' then
    raise exception 'Cashiers can only reconcile Shop Cash.' using errcode = '42501';
  end if;
  return v_acc;
end $$;
revoke all on function private.recon_cash_account(uuid, text) from public, anon, authenticated;

create or replace function private.recon_online_account(p_shop uuid, p_account_id text)
returns public.finance_accounts
language plpgsql stable security definer set search_path = '' as $$
declare v_acc public.finance_accounts%rowtype;
begin
  if auth.uid() is null or not private.is_shop_member(p_shop) then
    raise exception 'Not a member of this shop.' using errcode = '42501';
  end if;
  select * into v_acc from public.finance_accounts where id = p_account_id;
  if not found or v_acc."isArchived" then
    raise exception 'Online account not found or archived.' using errcode = '22023';
  end if;
  if coalesce(v_acc."accountClass", case when v_acc.type = 'shopCash' then 'cash' else 'online' end) <> 'online' then
    raise exception '% is not an Online account. Customer cash exchange needs an Online-class account (receivable/payable accounts cannot be used).', v_acc.name
      using errcode = '22023';
  end if;
  if private.is_cashier() and v_acc."accessScope" = 'adminOnly' then
    raise exception 'This account is owner/admin only. Cashiers cannot use it.'
      using errcode = '42501';
  end if;
  if v_acc."ownerShopId" = p_shop then return v_acc; end if;
  if v_acc."shareScope" = 'sharedLinked'
     and private.are_shops_directly_linked(p_shop, v_acc."ownerShopId") then
    return v_acc;
  end if;
  raise exception 'That online account belongs to the other shop and is not shared with this shop.'
    using errcode = '42501';
end $$;
revoke all on function private.recon_online_account(uuid, text) from public, anon, authenticated;

create or replace function public.get_account_reconciliation_accounts(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_cashier boolean := private.is_cashier();
begin
  if auth.uid() is null or not private.is_shop_member(p_shop_id) then
    raise exception 'Not a member of this shop.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'cashAccounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'type', a.type, 'balance', a.balance,
        'accountClass', 'cash', 'shareScope', a."shareScope", 'accessScope', a."accessScope",
        'ownerShopId', a."ownerShopId", 'isOwnShop', true)
        order by (a.type = 'shopCash') desc, a.name)
      from public.finance_accounts a
      where a."ownerShopId" = p_shop_id and not a."isArchived"
        and coalesce(a."accountClass", case when a.type = 'shopCash' then 'cash' else 'online' end) = 'cash'
        and (not v_cashier or (a.type = 'shopCash' and a."accessScope" = 'allStaff'))), '[]'::jsonb),
    'onlineAccounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'type', a.type, 'balance', a.balance,
        'accountClass', 'online', 'shareScope', a."shareScope", 'accessScope', a."accessScope",
        'ownerShopId', a."ownerShopId",
        'isOwnShop', a."ownerShopId" = p_shop_id,
        'bankName', a."bankName", 'accountNumber', case when v_cashier then null else a."accountNumber" end)
        order by (a."ownerShopId" = p_shop_id) desc, a.name)
      from public.finance_accounts a
      where not a."isArchived"
        and coalesce(a."accountClass", case when a.type = 'shopCash' then 'cash' else 'online' end) = 'online'
        and (not v_cashier or a."accessScope" = 'allStaff')
        and (a."ownerShopId" = p_shop_id
             or (a."shareScope" = 'sharedLinked'
                 and private.are_shops_directly_linked(p_shop_id, a."ownerShopId")))),
      '[]'::jsonb));
end $$;
revoke all on function public.get_account_reconciliation_accounts(uuid) from public, anon;
grant execute on function public.get_account_reconciliation_accounts(uuid) to authenticated;

create or replace function private.cash_recon_breakdown(
  p_shop uuid, p_date date, p_account_id text, p_exclude_recon_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_start timestamptz := (p_date::timestamp at time zone 'Asia/Karachi');
  v_end   timestamptz := ((p_date + 1)::timestamp at time zone 'Asia/Karachi');
  v_opening numeric; v jsonb; v_online_info numeric; v_items jsonb;
begin
  select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)
    into v_opening
    from public.finance_transactions
   where "accountId" = p_account_id and "occurredAt" < v_start;

  with day_tx as (
    select t.*,
      exists (select 1 from public.bill_payments bp
               where bp."financeTransactionId" = t.id) as is_bill_payment
    from public.finance_transactions t
    where t."accountId" = p_account_id
      and t."occurredAt" >= v_start and t."occurredAt" < v_end
      and not (t."referenceType" = 'cashReconciliation'
               and p_exclude_recon_id is not null
               and t."referenceId" = p_exclude_recon_id)
  )
  select jsonb_build_object(
    'openingBalance', v_opening,
    'cashSales', coalesce(sum(amount) filter (where type = 'sale' and direction = 'in'
      and coalesce(description,'') not like '%(Cash)%'), 0),
    'splitCashSales', coalesce(sum(amount) filter (where type = 'sale' and direction = 'in'
      and coalesce(description,'') like '%(Cash)%'), 0),
    'returns', coalesce(sum(amount) filter (where type = 'saleReversal' and direction = 'out'), 0),
    'creditCashReceived', coalesce(sum(amount) filter (where type = 'creditPayment' and direction = 'in'), 0),
    'customerCashIn', coalesce(sum(amount) filter (where "referenceType" = 'customerCashExchange' and direction = 'in'), 0),
    'customerCashOut', coalesce(sum(amount) filter (where "referenceType" = 'customerCashExchange' and direction = 'out'), 0),
    'transfersIn', coalesce(sum(amount) filter (where type = 'transferIn'
      and coalesce("referenceType",'') <> 'customerCashExchange'), 0),
    'transfersOut', coalesce(sum(amount) filter (where type = 'transferOut'
      and coalesce("referenceType",'') <> 'customerCashExchange'), 0),
    'cashExpenses', coalesce(sum(amount) filter (where type = 'expense' and direction = 'out'
      and not is_bill_payment), 0),
    'cashBillPayments', coalesce(sum(amount) filter (where type = 'expense' and direction = 'out'
      and is_bill_payment), 0),
    'expenseReversals', coalesce(sum(amount) filter (where type = 'expenseReversal' and direction = 'in'), 0),
    'payouts', coalesce(sum(amount) filter (where type = 'payout' and direction = 'out'), 0),
    'adjustments', coalesce(sum(case when direction = 'in' then amount else -amount end)
      filter (where type in ('adjustment','opening')), 0),
    'otherIn', coalesce(sum(amount) filter (where direction = 'in'
      and type not in ('sale','creditPayment','transferIn','expenseReversal','adjustment','opening')), 0),
    'otherOut', coalesce(sum(amount) filter (where direction = 'out'
      and type not in ('saleReversal','transferOut','expense','payout','adjustment','opening')), 0),
    'netMovement', coalesce(sum(case when direction = 'in' then amount else -amount end), 0)
  ) into v from day_tx;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'type', t.type, 'direction', t.direction, 'amount', t.amount,
      'category', t.category, 'description', private.redact_owner_account_text(t.description),
      'referenceType', t."referenceType", 'occurredAt', t."occurredAt",
      'actorName', t."actorName") order by t."occurredAt", t.id), '[]'::jsonb)
    into v_items
    from public.finance_transactions t
   where t."accountId" = p_account_id
     and t."occurredAt" >= v_start and t."occurredAt" < v_end
     and not (t."referenceType" = 'cashReconciliation'
              and p_exclude_recon_id is not null
              and t."referenceId" = p_exclude_recon_id);

  -- Online sale today (information only; it does not enter cash).
  select coalesce(sum(case
      when s."paymentMethod" = 'online' then s."totalAmount"
      when s."paymentMethod" = 'split'
        then coalesce(private.finite_numeric(s."splitAmounts"->>'online'), 0)
      else 0 end), 0)
    into v_online_info
    from public.sales s
   where s."shopId" = p_shop
     and s."saleDate" >= v_start and s."saleDate" < v_end
     and coalesce(s."paymentMethod",'') <> 'return';

  return v || jsonb_build_object(
    'onlineSalesInfo', round(v_online_info),
    'expectedClosing', v_opening + (v->>'netMovement')::numeric,
    'items', v_items);
end $$;
revoke all on function private.cash_recon_breakdown(uuid, date, text, text)
  from public, anon, authenticated;

-- Re-assert SQL 11 reference types (older finance migration reruns in
-- rehearsal would otherwise drop cashReconciliation/customerCashExchange).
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
       'credit','opening','adjustment','cashReconciliation','customerCashExchange'));
end $$;

commit;
