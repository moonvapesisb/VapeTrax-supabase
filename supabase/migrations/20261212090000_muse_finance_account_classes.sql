-- Created by Muse (Sheru) — Muse SQL 9
-- Status: Applied live 12 Dec 2026 — finance account classification and sharing scope.
-- Additive/rerun-safe. Cash+Online totals exclude Other Current Assets and
-- Current Liabilities. Liability balances are stored negative (amount owed).

begin;

alter table public.finance_accounts
  add column if not exists "accountClass" text,
  add column if not exists "shareScope" text;

-- Backfill only missing/invalid values so reruns never overwrite admin edits.
update public.finance_accounts
   set "accountClass" = case
         when type = 'shopCash' then 'cash'
         when type = 'primaryOnline' then 'online'
         when type = 'secondaryBank' and name ilike '%payable%' then 'currentLiability'
         when type = 'secondaryBank' and name ilike '%receivable%' then 'otherCurrentAsset'
         else 'online'
       end
 where "accountClass" is null
    or "accountClass" not in ('cash', 'online', 'otherCurrentAsset', 'currentLiability');

update public.finance_accounts
   set "shareScope" = case
         when type = 'secondaryBank'
              and name not ilike '%receivable%'
              and name not ilike '%payable%'
           then 'sharedLinked'
         else 'shopOnly'
       end
 where "shareScope" is null
    or "shareScope" not in ('shopOnly', 'sharedLinked');

-- System accounts are always fixed, even if an old/manual value differs.
update public.finance_accounts
   set "accountClass" = 'cash', "shareScope" = 'shopOnly'
 where type = 'shopCash'
   and ("accountClass" is distinct from 'cash' or "shareScope" is distinct from 'shopOnly');

update public.finance_accounts
   set "accountClass" = 'online', "shareScope" = 'shopOnly'
 where type = 'primaryOnline'
   and ("accountClass" is distinct from 'online' or "shareScope" is distinct from 'shopOnly');

alter table public.finance_accounts
  alter column "accountClass" set default 'online',
  alter column "accountClass" set not null,
  alter column "shareScope" set default 'shopOnly',
  alter column "shareScope" set not null;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'finance_accounts_account_class_check'
       and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_account_class_check
      check ("accountClass" in ('cash', 'online', 'otherCurrentAsset', 'currentLiability'));
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'finance_accounts_share_scope_check'
       and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_share_scope_check
      check ("shareScope" in ('shopOnly', 'sharedLinked'));
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'finance_accounts_system_class_scope_check'
       and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_system_class_scope_check
      check (
        (type = 'shopCash' and "accountClass" = 'cash' and "shareScope" = 'shopOnly')
        or (type = 'primaryOnline' and "accountClass" = 'online' and "shareScope" = 'shopOnly')
        or type = 'secondaryBank'
      );
  end if;
end $$;

-- Keep system accounts fixed even for older ensure-shop code that does not
-- supply class/scope (defaults would otherwise make Shop Cash look online).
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
  elsif new.type = 'primaryOnline' then
    new."accountClass" := 'online';
    new."shareScope" := 'shopOnly';
  end if;
  return new;
end;
$$;

drop trigger if exists finance_accounts_class_guard on public.finance_accounts;
create trigger finance_accounts_class_guard
  before insert or update of type, "accountClass", "shareScope"
  on public.finance_accounts
  for each row execute function private.finance_account_class_guard();

create index if not exists finance_accounts_owner_class_idx
  on public.finance_accounts ("ownerShopId", "accountClass", "shareScope")
  where not "isArchived";

-- New shops get correctly classified system accounts.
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
    balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt"
  )
  values (
    pg_catalog.gen_random_uuid()::text, p_shop, p_shop, 'Shop Cash', 'shopCash',
    'cash', 'shopOnly', 0, false, false, now(), now()
  )
  on conflict ("ownerShopId") where (type = 'shopCash' and not "isArchived") do nothing;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope",
    balance, "isOverdrawn", "isArchived", "createdAt", "updatedAt"
  )
  values (
    pg_catalog.gen_random_uuid()::text, p_shop, p_shop, 'Primary Online', 'primaryOnline',
    'online', 'shopOnly', 0, false, false, now(), now()
  )
  on conflict ("ownerShopId") where (type = 'primaryOnline' and not "isArchived") do nothing;
end;
$$;

-- Direct visibility: own shop admin all; cashier own Shop Cash; linked admin
-- only secondary accounts explicitly shared. Shop-only other-shop accounts
-- are available read-only through the linked summary RPC below.
select private.drop_all_policies('public', 'finance_accounts');
create policy finance_accounts_select on public.finance_accounts
  for select to authenticated
  using (
    (
      private.is_shop_member("ownerShopId")
      and (type = 'shopCash' or not private.is_cashier())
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
           where a.id = finance_transactions."accountId" and a.type = 'shopCash'
        )
      )
    )
    or (
      not private.is_cashier()
      and private.are_shops_directly_linked((select auth.uid()), "ownerShopId")
      and exists (
        select 1 from public.finance_accounts a
         where a.id = finance_transactions."accountId"
           and a.type = 'secondaryBank'
           and a."shareScope" = 'sharedLinked'
      )
    )
  );

-- Central write gate used by transfer/payout/opening/reverse/expense/bills.
create or replace function private.finance_check_write_account(p_shop uuid, p_account_id text)
returns public.finance_accounts
language plpgsql
stable
set search_path = ''
as $$
declare
  v_acc public.finance_accounts%rowtype;
begin
  select * into v_acc from public.finance_accounts where id = p_account_id;
  if not found or v_acc."isArchived" then
    raise exception 'Account not found or archived.' using errcode = '22023';
  end if;
  if v_acc."ownerShopId" = p_shop then
    if private.is_cashier() and v_acc.type <> 'shopCash' then
      raise exception 'Cashiers can only use Shop Cash.' using errcode = '42501';
    end if;
    return v_acc;
  end if;
  if v_acc.type = 'secondaryBank'
     and v_acc."shareScope" = 'sharedLinked'
     and not private.is_cashier()
     and private.are_shops_directly_linked(p_shop, v_acc."ownerShopId") then
    return v_acc;
  end if;
  raise exception 'Unauthorized account access. This account is not shared with your shop.'
    using errcode = '42501';
end;
$$;

-- Expenses and payouts may only leave Cash/Online accounts. This trigger is
-- the final guard for every RPC path (expenses, bill payments, inventory
-- purchases, expense edits and payouts). Reversals/transfers/opening remain
-- allowed so assets/liabilities can be settled and corrected.
create or replace function private.finance_payable_account_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_class text;
  v_name text;
begin
  if new.type in ('expense', 'payout') and new.direction = 'out' then
    select a."accountClass", a.name into v_class, v_name
      from public.finance_accounts a
     where a.id = new."accountId";
    if v_class not in ('cash', 'online') then
      raise exception 'Expenses and payouts can only be paid from Cash or Online accounts. % is %.',
        coalesce(v_name, new."accountId"), coalesce(v_class, 'unknown')
        using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists finance_transactions_payable_account_guard
  on public.finance_transactions;
create trigger finance_transactions_payable_account_guard
  before insert on public.finance_transactions
  for each row execute function private.finance_payable_account_guard();

-- v2 create: classification + sharing + liability opening owed (negative).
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
  if v_open = 'NaN'::numeric or abs(v_open) = 'Infinity'::numeric
     or v_open < 0 or v_open <> trunc(v_open) or v_open >= 1000000000000 then
    raise exception 'Opening balance/amount owed must be a whole number of rupees >= 0.'
      using errcode = '22023';
  end if;

  insert into public.finance_accounts (
    id, "shopId", "ownerShopId", name, type, "accountClass", "shareScope",
    "bankName", "accountNumber", balance, "isOverdrawn", "isArchived",
    "createdAt", "updatedAt"
  )
  values (
    p_id, p_shop_id, p_shop_id, v_name, 'secondaryBank', v_class, v_scope,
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
    'accountClass', v_class, 'shareScope', v_scope
  );
end;
$$;

-- Old create signature remains for queued clients; new accounts default
-- Online / Only this shop. SyncEngine sends old queued shared-bank payloads
-- through v2 with sharedLinked to preserve their original intent.
create or replace function public.create_finance_account(
  p_id text,
  p_shop_id uuid,
  p_name text,
  p_type text,
  p_bank_name text default null,
  p_account_number text default null,
  p_opening_balance numeric default 0,
  p_opening_tx_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.create_finance_account_v2(
    p_id, p_shop_id, p_name, p_type, p_bank_name, p_account_number,
    p_opening_balance, p_opening_tx_id, 'online', 'shopOnly'
  );
end;
$$;

-- v2 edit. Null class/scope keeps current values (old queued update payloads).
create or replace function public.update_finance_account_v2(
  p_id text,
  p_name text,
  p_bank_name text default null,
  p_account_number text default null,
  p_account_class text default null,
  p_share_scope text default null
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

  if v_class not in ('cash', 'online', 'otherCurrentAsset', 'currentLiability') then
    raise exception 'Account class must be Cash, Online, Other Current Asset, or Current Liability.'
      using errcode = '22023';
  end if;
  if v_scope not in ('shopOnly', 'sharedLinked') then
    raise exception 'Share scope must be Only this shop or Shared with linked shop.'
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
         "updatedAt"     = now()
   where id = p_id;

  return jsonb_build_object(
    'status', 'applied', 'id', p_id,
    'accountClass', v_class, 'shareScope', v_scope
  );
end;
$$;

create or replace function public.update_finance_account(
  p_id text,
  p_name text,
  p_bank_name text default null,
  p_account_number text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.update_finance_account_v2(
    p_id, p_name, p_bank_name, p_account_number, null, null
  );
end;
$$;

-- Opening amount on a liability is amount owed: stored negative.
create or replace function public.record_opening_balance(
  p_id text,
  p_shop_id uuid,
  p_account_id text,
  p_amount numeric,
  p_notes text default null,
  p_occurred_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_acc        public.finance_accounts%rowtype;
  v_occurred   timestamptz := coalesce(p_occurred_at, now());
  v_direction  text;
  v_actor_name text;
  v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can record opening balances.' using errcode = '42501';
  end if;
  if p_amount is null or p_amount = 'NaN'::numeric or abs(p_amount) = 'Infinity'::numeric
     or p_amount <= 0 or p_amount <> trunc(p_amount) or p_amount >= 1000000000000 then
    raise exception 'Amount must be a whole number of rupees above 0.' using errcode = '22023';
  end if;
  if v_occurred > now() + interval '10 minutes' then
    v_occurred := now();
  end if;

  v_acc := private.finance_check_write_account(p_shop_id, p_account_id);
  perform 1 from public.finance_accounts where id = p_account_id for update;
  v_direction := case when v_acc."accountClass" = 'currentLiability' then 'out' else 'in' end;
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", type, direction, amount,
    description, notes, "referenceId", "referenceType",
    "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
  )
  values (
    p_id, p_shop_id, v_acc."ownerShopId", p_account_id, 'opening', v_direction, p_amount,
    case when v_direction = 'out'
      then 'Opening amount owed: ' || v_acc.name
      else 'Opening balance: ' || v_acc.name end,
    nullif(btrim(coalesce(p_notes, '')), ''),
    p_id, 'opening',
    coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
    v_uid::text, v_occurred, now(), now()
  )
  on conflict (id) do nothing;

  if not found then
    return jsonb_build_object('status', 'duplicate', 'id', p_id);
  end if;
  return jsonb_build_object('status', 'applied', 'id', p_id);
end;
$$;

-- Linked summary: legacy cash/primary fields plus every account and totals.
-- This is read-only visibility for shop-only accounts; direct table access
-- and writes remain sharedLinked-only.
create or replace function public.get_linked_shops_finance_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop uuid := private.transfer_shop_of_caller();
begin
  if v_shop is null then
    raise exception 'Only the shop admin can view linked shop balances.' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'shopId', o.other_shop,
      'shopName', private.transfer_shop_name(o.other_shop),
      'shopCashBalance', coalesce((
        select a.balance from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and a.type = 'shopCash' and not a."isArchived" limit 1
      ), 0),
      'shopCashOverdrawn', coalesce((
        select a."isOverdrawn" from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and a.type = 'shopCash' and not a."isArchived" limit 1
      ), false),
      'primaryOnlineBalance', coalesce((
        select a.balance from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and a.type = 'primaryOnline' and not a."isArchived" limit 1
      ), 0),
      'primaryOnlineName', coalesce((
        select a.name from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and a.type = 'primaryOnline' and not a."isArchived" limit 1
      ), 'Primary Online'),
      'primaryOnlineOverdrawn', coalesce((
        select a."isOverdrawn" from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and a.type = 'primaryOnline' and not a."isArchived" limit 1
      ), false),
      'accounts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', a.id,
          'name', a.name,
          'type', a.type,
          'accountClass', a."accountClass",
          'shareScope', a."shareScope",
          'balance', a.balance,
          'isOverdrawn', case
            when a."accountClass" = 'currentLiability' then a.balance > 0
            else a.balance < 0
          end
        ) order by
          case a."accountClass"
            when 'cash' then 1 when 'online' then 2
            when 'otherCurrentAsset' then 3 else 4 end,
          lower(a.name), a.id)
          from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and not a."isArchived"
      ), '[]'::jsonb),
      'cashOnlineTotal', coalesce((
        select sum(a.balance) from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and not a."isArchived"
           and a."accountClass" in ('cash', 'online')
      ), 0),
      'otherCurrentAssetTotal', coalesce((
        select sum(a.balance) from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and not a."isArchived"
           and a."accountClass" = 'otherCurrentAsset'
      ), 0),
      'currentLiabilityTotal', coalesce((
        select sum(abs(a.balance)) from public.finance_accounts a
         where a."ownerShopId" = o.other_shop and not a."isArchived"
           and a."accountClass" = 'currentLiability'
      ), 0)
    ) order by lower(private.transfer_shop_name(o.other_shop)), o.other_shop)
    from (
      select case when l."shopA" = v_shop then l."shopB" else l."shopA" end as other_shop
        from public.shop_links l
       where l."shopA" = v_shop or l."shopB" = v_shop
    ) o
  ), '[]'::jsonb);
end;
$$;

revoke all on function private.ensure_shop_finance_accounts(uuid)
  from public, anon, authenticated;
revoke all on function private.finance_check_write_account(uuid, text)
  from public, anon, authenticated;
revoke all on function private.finance_payable_account_guard()
  from public, anon, authenticated;
revoke all on function private.finance_account_class_guard()
  from public, anon, authenticated;
revoke all on function public.create_finance_account_v2(text, uuid, text, text, text, text, numeric, text, text, text)
  from public, anon;
revoke all on function public.update_finance_account_v2(text, text, text, text, text, text)
  from public, anon;
revoke all on function public.create_finance_account(text, uuid, text, text, text, text, numeric, text)
  from public, anon;
revoke all on function public.update_finance_account(text, text, text, text)
  from public, anon;
revoke all on function public.record_opening_balance(text, uuid, text, numeric, text, timestamptz)
  from public, anon;
revoke all on function public.get_linked_shops_finance_summary()
  from public, anon;

grant execute on function public.create_finance_account_v2(text, uuid, text, text, text, text, numeric, text, text, text)
  to authenticated;
grant execute on function public.update_finance_account_v2(text, text, text, text, text, text)
  to authenticated;
grant execute on function public.create_finance_account(text, uuid, text, text, text, text, numeric, text)
  to authenticated;
grant execute on function public.update_finance_account(text, text, text, text)
  to authenticated;
grant execute on function public.record_opening_balance(text, uuid, text, numeric, text, timestamptz)
  to authenticated;
grant execute on function public.get_linked_shops_finance_summary()
  to authenticated;

commit;
