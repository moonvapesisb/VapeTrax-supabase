-- Created by Muse (Sheru) — Muse SQL 17: Askari bank group (total in Hostelcity only)
-- Status: Applied live 14 Dec 2026.
-- =====================================================================
-- Askari bank-group model (user-confirmed, 13 Dec 2026). There is ONE
-- Askari bank account, split into two shop shares that stay separate
-- rows/ledgers: 'Askari Bank Hostelcity' (Hostelcity share) and
-- 'Askari Bank Barakahu' (Barakahu share). The Askari TOTAL
-- (Hostelcity share + Barakahu share) lives in Hostelcity only:
--   * Barakahu sees only its own share. The Hostelcity share must not
--     appear anywhere in Barakahu: account lists, totals, Account
--     Reconciliation, selectors or ledger. Barakahu's combined
--     cash+online therefore excludes the Hostelcity share (the true
--     combined total exists only in the Hostelcity view, otherwise
--     Barakahu could derive the Hostelcity share by subtraction).
--   * Hostelcity sees its own share plus, through the linked summary,
--     the Barakahu share, so the UI can show the Askari total with its
--     derivation and count the Barakahu share once in Hostelcity's
--     cash+online. Hostelcity still cannot select the Barakahu share
--     row or its transactions directly (RLS stays shop-only).
--   * A payment debits the paying shop's OWN share only. Any debit
--     (direction='out' finance transaction, including sale reversals,
--     adjustments and exchange reversals) that exceeds the share's own
--     balance is refused with a share-only message, even when the
--     combined Askari total would cover it. Transfer funds into the
--     share first (own cash/online -> own share, or a share-to-share
--     rebalance transfer between the two shops).
--   * Both shares are owner/admin-only; cashiers see neither.
-- How: both rows are tagged bankGroupKey='askari' with
-- bankGroupTotalShopId = the Hostelcity shop, and forced to
-- accountClass='online', shareScope='shopOnly', accessScope=
-- 'adminOnly'. Forcing shopOnly closes the old sharedLinked leak
-- (RLS, recon list and every write gate key off shareScope). The
-- linked summary additionally filters the host share out of a
-- non-host caller's branch accounts AND cashOnlineTotal, and both
-- summary/recon account objects carry bankGroupKey +
-- bankGroupTotalShopId so the UI can derive the total in Hostelcity.
-- Balances are untouched. Additive/rerun-safe. One transaction.
-- Apply AFTER Muse SQL 16 (edit sale receipt); this file does not
-- replace process_checkout/process_reversal.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.shop_links') is null
     or to_regclass('private.sale_edits') is null
     or to_regprocedure('private.finance_check_write_account(uuid,text)') is null
     or to_regprocedure('private.transfer_shop_short_name(uuid)') is null
     or to_regprocedure('private.are_shops_directly_linked(uuid,uuid)') is null
     or to_regprocedure('public.update_finance_account_v3(text,text,text,text,text,text,text)') is null
     or to_regprocedure('public.get_linked_shops_finance_summary()') is null
     or to_regprocedure('public.get_account_reconciliation_accounts(uuid)') is null
     or to_regprocedure('public.transfer_funds(text,text,text,uuid,text,text,numeric,text,text,timestamptz)') is null
     or to_regprocedure('public.edit_sale_receipt(uuid,text,text,timestamptz,jsonb,jsonb,jsonb,jsonb)') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'finance_accounts'
                       and column_name = 'accessScope')
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'finance_accounts'
                       and column_name = 'counterpartyShopId') then
    raise exception 'apply Muse SQL 9/10/13/16 before Muse SQL 17 (Askari bank group)';
  end if;
end $$;

-- 1. Bank-group columns ---------------------------------------------------
-- bankGroupKey groups the shares of one real bank account across shops;
-- bankGroupTotalShopId is the shop that may see the group total.
alter table public.finance_accounts
  add column if not exists "bankGroupKey" text,
  add column if not exists "bankGroupTotalShopId" uuid references auth.users(id);

-- 2. Class guard: Muse SQL 13 body + bank-group forcing -------------------
-- A bank-group share is always Online / Only this shop / Owner-Admin
-- only, even for older queued payloads or direct updates, and its group
-- tag cannot be cleared or moved by an update (only a migration can).
create or replace function private.finance_account_class_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old."bankGroupKey" is not null then
    new."bankGroupKey" := old."bankGroupKey";
    new."bankGroupTotalShopId" := old."bankGroupTotalShopId";
  end if;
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
  if new."bankGroupKey" is not null then
    new."accountClass" := 'online';
    new."shareScope" := 'shopOnly';
    new."accessScope" := 'adminOnly';
  end if;
  return new;
end;
$$;
revoke all on function private.finance_account_class_guard()
  from public, anon, authenticated;

drop trigger if exists finance_accounts_class_guard on public.finance_accounts;
create trigger finance_accounts_class_guard
  before insert or update of type, "accountClass", "shareScope", "accessScope",
    name, "bankName", "bankGroupKey", "bankGroupTotalShopId"
  on public.finance_accounts
  for each row execute function private.finance_account_class_guard();

-- 3. Backfill the Askari pair ---------------------------------------------
-- Exact account names on directly linked shops, cross-checked against
-- the owning shop's short name, so a stray same-named account in an
-- unrelated shop is never tagged. Exactly one valid share, duplicates,
-- or an exact-name pair whose shop names do not match are ambiguous:
-- stop with a clear message instead of guessing. Neither share present
-- (fresh clone) is a no-op. An already-tagged pair is preserved as-is
-- (reruns, and renames of a share, never re-raise or re-tag).
do $$
declare
  v_tagged       integer;
  v_owners       integer;
  v_totals       integer;
  v_total_owner  boolean;
  v_owner_list   uuid[];
  v_host         integer;
  v_barak        integer;
  v_exact_host   integer;
  v_exact_barak  integer;
  v_host_id      text;
  v_barak_id     text;
  v_host_owner   uuid;
  v_barak_owner  uuid;
begin
  select count(*) into v_tagged
    from public.finance_accounts
   where "bankGroupKey" = 'askari' and not "isArchived";

  if v_tagged > 0 then
    if v_tagged <> 2 then
      raise exception 'Askari bank group is partly tagged: % active account(s) carry bankGroupKey=askari, expected exactly 2 shares. Fix the tagging manually before rerunning Muse SQL 17.', v_tagged;
    end if;
    select count(distinct "ownerShopId"),
           count(distinct "bankGroupTotalShopId"),
           bool_or("ownerShopId" = "bankGroupTotalShopId"),
           array_agg("ownerShopId" order by "ownerShopId")
      into v_owners, v_totals, v_total_owner, v_owner_list
      from public.finance_accounts
     where "bankGroupKey" = 'askari' and not "isArchived";
    if v_owners <> 2 or v_totals <> 1 or not coalesce(v_total_owner, false)
       or not private.are_shops_directly_linked(v_owner_list[1], v_owner_list[2]) then
      raise exception 'Askari bank group tagging is inconsistent (shares must belong to two directly linked shops with one total shop that owns a share). Fix it manually before rerunning Muse SQL 17.';
    end if;
    update public.finance_accounts
       set "accountClass" = 'online',
           "shareScope" = 'shopOnly',
           "accessScope" = 'adminOnly'
     where "bankGroupKey" = 'askari' and not "isArchived"
       and ("accountClass" <> 'online' or "shareScope" <> 'shopOnly'
            or "accessScope" <> 'adminOnly');
    return;
  end if;

  select count(*) filter (where name = 'Askari Bank Hostelcity'
             and private.transfer_shop_short_name("ownerShopId") = 'Hostelcity'),
         count(*) filter (where name = 'Askari Bank Barakahu'
             and private.transfer_shop_short_name("ownerShopId") = 'Barakahu'),
         count(*) filter (where name = 'Askari Bank Hostelcity'),
         count(*) filter (where name = 'Askari Bank Barakahu')
    into v_host, v_barak, v_exact_host, v_exact_barak
    from public.finance_accounts
   where type = 'secondaryBank' and not "isArchived"
     and name in ('Askari Bank Hostelcity', 'Askari Bank Barakahu');

  if v_host = 0 and v_barak = 0 then
    if v_exact_host > 0 and v_exact_barak > 0 then
      raise exception 'Found Askari Bank Hostelcity and Askari Bank Barakahu accounts, but their owning shops are not named Hostelcity/Barakahu, so the Askari bank group cannot be tagged safely. Check the shop names in Settings, then rerun Muse SQL 17.';
    end if;
    return; -- fresh clone / no Askari pair: nothing to tag
  end if;

  if v_host <> 1 or v_barak <> 1 then
    raise exception 'Askari bank group needs exactly one Askari Bank Hostelcity share in the Hostelcity shop and one Askari Bank Barakahu share in the Barakahu shop; found % Hostelcity and % Barakahu candidate(s). Create/rename/archive accounts so exactly one of each exists, then rerun Muse SQL 17.', v_host, v_barak;
  end if;

  select id, "ownerShopId" into v_host_id, v_host_owner
    from public.finance_accounts
   where type = 'secondaryBank' and not "isArchived"
     and name = 'Askari Bank Hostelcity'
     and private.transfer_shop_short_name("ownerShopId") = 'Hostelcity';
  select id, "ownerShopId" into v_barak_id, v_barak_owner
    from public.finance_accounts
   where type = 'secondaryBank' and not "isArchived"
     and name = 'Askari Bank Barakahu'
     and private.transfer_shop_short_name("ownerShopId") = 'Barakahu';

  if v_host_owner = v_barak_owner
     or not private.are_shops_directly_linked(v_host_owner, v_barak_owner) then
    raise exception 'Askari Bank Hostelcity and Askari Bank Barakahu must belong to two directly linked shops before they can form one bank group. Link the shops, then rerun Muse SQL 17.';
  end if;

  update public.finance_accounts
     set "bankGroupKey" = 'askari',
         "bankGroupTotalShopId" = v_host_owner,
         "accountClass" = 'online',
         "shareScope" = 'shopOnly',
         "accessScope" = 'adminOnly'
   where id in (v_host_id, v_barak_id);
end $$;

-- Shape checks + one active share per shop per group.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'finance_accounts_bank_group_pair_check'
                    and conrelid = 'public.finance_accounts'::regclass) then
    alter table public.finance_accounts
      add constraint finance_accounts_bank_group_pair_check
      check (("bankGroupKey" is null) = ("bankGroupTotalShopId" is null));
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'finance_accounts_bank_group_shape_check'
                    and conrelid = 'public.finance_accounts'::regclass) then
    alter table public.finance_accounts
      add constraint finance_accounts_bank_group_shape_check
      check ("bankGroupKey" is null or (
        btrim("bankGroupKey") <> ''
        and type = 'secondaryBank'
        and "accountClass" = 'online'
        and "shareScope" = 'shopOnly'
        and "accessScope" = 'adminOnly'));
  end if;
end $$;

create unique index if not exists finance_accounts_bank_group_unique
  on public.finance_accounts ("bankGroupKey", "ownerShopId")
  where "bankGroupKey" is not null and not "isArchived";
create index if not exists finance_accounts_bank_group_idx
  on public.finance_accounts ("bankGroupKey")
  where "bankGroupKey" is not null;

-- 4. Debit guard: a share can never pay out more than its own balance ----
-- Every money movement lands in finance_transactions, so this one guard
-- covers payout, expense, bill payment, exchange, transfer-out, sale
-- reversal, adjustment/fund reversal and credit-payment reversal legs.
-- It is strict for ALL out legs: a reversal that would overdraw the
-- share is refused too; transfer funds into the share first. In legs
-- are never blocked. An already-posted transaction id passes through
-- (BEFORE INSERT fires even for ON CONFLICT DO NOTHING retries, and a
-- retry must stay an idempotent no-op). The message names only this
-- account and its share balance: never the group total or other shop.
-- Trigger name sorts after finance_transactions_admin_only_guard and
-- before finance_transactions_before_insert / _payable_account_guard.
create or replace function private.finance_tx_bank_group_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name    text;
  v_balance numeric;
  v_group   text;
begin
  if new.direction <> 'out' then
    return new;
  end if;
  if exists (select 1 from public.finance_transactions t where t.id = new.id) then
    return new;
  end if;
  select a.name, a.balance, a."bankGroupKey"
    into v_name, v_balance, v_group
    from public.finance_accounts a
   where a.id = new."accountId"
   for update;
  if not found or v_group is null then
    return new;
  end if;
  if new.amount > v_balance then
    raise exception 'Insufficient balance in %: this account''s share balance is Rs %, so Rs % cannot be paid out of it. Transfer funds into this account first, or pay from another account.',
      v_name, trim_scale(v_balance), trim_scale(new.amount)
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.finance_tx_bank_group_guard()
  from public, anon, authenticated;

drop trigger if exists finance_transactions_bank_group_guard
  on public.finance_transactions;
create trigger finance_transactions_bank_group_guard
  before insert on public.finance_transactions
  for each row execute function private.finance_tx_bank_group_guard();

-- 5. Edit account: bank-group shares are locked ---------------------------
-- Muse SQL 13 body; only the group lock and the group fields in the
-- result are new. Name/bank name/account number edits still work, and
-- the v2 wrapper (which passes null class/scope) keeps working for
-- renames; a queued v2/v3 payload trying to re-share or de-adminOnly a
-- share is refused. create_finance_account_v3/v2 are unchanged.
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
  if v_acc."bankGroupKey" is not null
     and (v_class <> v_acc."accountClass"
          or v_scope <> v_acc."shareScope"
          or v_access <> v_acc."accessScope") then
    raise exception '% is a bank-group share account: its class, sharing and access are fixed (Online, Only this shop, Owner/Admin only) and cannot be changed. Its name and bank details can still be edited.', v_acc.name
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
    'accountClass', v_class, 'shareScope', v_scope, 'accessScope', v_access,
    'bankGroupKey', v_acc."bankGroupKey",
    'bankGroupTotalShopId', v_acc."bankGroupTotalShopId"
  );
end;
$$;

revoke all on function public.update_finance_account_v3(
  text, text, text, text, text, text, text) from public, anon;
grant execute on function public.update_finance_account_v3(
  text, text, text, text, text, text, text) to authenticated;

-- Archiving one share would silently break the bank-group pair, so it
-- is blocked with a clear reason (20261127100000 body + group check).
create or replace function public.archive_finance_account(p_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_acc public.finance_accounts%rowtype;
begin
  select * into v_acc from public.finance_accounts where id = p_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if not private.legacy_is_shop_admin(v_acc."ownerShopId") then
    raise exception 'Only the owning shop admin can archive this account.' using errcode = '42501';
  end if;
  if v_acc."bankGroupKey" is not null then
    raise exception '% is a bank-group share account and cannot be archived while it is part of the bank group.', v_acc.name
      using errcode = '22023';
  end if;
  if v_acc.type <> 'secondaryBank' then
    raise exception 'Shop Cash and Primary Online accounts cannot be archived.' using errcode = '22023';
  end if;
  if v_acc.balance <> 0 then
    raise exception 'Transfer or zero out the balance (Rs %) before archiving this account.', v_acc.balance using errcode = '22023';
  end if;

  update public.finance_accounts
     set "isArchived" = true,
         "archivedAt" = now(),
         "updatedAt"  = now()
   where id = p_id and not "isArchived";

  return jsonb_build_object('status', 'applied', 'id', p_id);
end;
$$;

revoke all on function public.archive_finance_account(text) from public, anon;
grant execute on function public.archive_finance_account(text) to authenticated;

-- 6. Linked summary: host share hidden from a non-host caller ------------
-- Muse SQL 13 body; branch account objects gain bankGroupKey /
-- bankGroupTotalShopId, and when the caller is not the group-total
-- shop, the host share (owner = bankGroupTotalShopId) is excluded from
-- the branch accounts and from every branch total, so neither the row
-- nor any total can leak it by subtraction. The host caller sees the
-- other shop's share normally (that is how Hostelcity derives the
-- Askari total). Admin-only, as before: cashiers are blocked.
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
            'bankGroupKey', a."bankGroupKey",
            'bankGroupTotalShopId', a."bankGroupTotalShopId",
            'balance', a.balance,
            'isOverdrawn', case when a."accountClass" = 'currentLiability'
                                then a.balance > 0 else a.balance < 0 end)
            order by case a."accountClass" when 'cash' then 0 when 'online' then 1
                       when 'otherCurrentAsset' then 2 else 3 end, lower(a.name))
            from public.finance_accounts a
           where a."ownerShopId" = other.shop and not a."isArchived"
             and not (a."bankGroupKey" is not null
                      and a."ownerShopId" = a."bankGroupTotalShopId"
                      and v_shop <> a."bankGroupTotalShopId")
        ), '[]'::jsonb),
        'cashOnlineTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" in ('cash', 'online')
            and not (a."bankGroupKey" is not null
                     and a."ownerShopId" = a."bankGroupTotalShopId"
                     and v_shop <> a."bankGroupTotalShopId")), 0),
        'otherCurrentAssetTotal', coalesce((select sum(a.balance) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'otherCurrentAsset'
            and not (a."bankGroupKey" is not null
                     and a."ownerShopId" = a."bankGroupTotalShopId"
                     and v_shop <> a."bankGroupTotalShopId")), 0),
        'currentLiabilityTotal', coalesce((select sum(abs(a.balance)) from public.finance_accounts a
          where a."ownerShopId" = other.shop and not a."isArchived"
            and a."accountClass" = 'currentLiability'
            and not (a."bankGroupKey" is not null
                     and a."ownerShopId" = a."bankGroupTotalShopId"
                     and v_shop <> a."bankGroupTotalShopId")), 0)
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

-- 7. Account Reconciliation account list ----------------------------------
-- Muse SQL 13 body; account objects gain bankGroupKey /
-- bankGroupTotalShopId. List logic is unchanged: because both shares
-- are now shopOnly, each shop's list contains only its own share (the
-- other share is no longer sharedLinked into the exchange selector),
-- and cashiers still see neither adminOnly share.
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
        'bankGroupKey', a."bankGroupKey",
        'bankGroupTotalShopId', a."bankGroupTotalShopId",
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
        'bankGroupKey', a."bankGroupKey",
        'bankGroupTotalShopId', a."bankGroupTotalShopId",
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

-- 8. Transfer funds: share-to-share rebalancing ---------------------------
-- 20261127100000 body (the latest definition; Muse SQL 13/16 did not
-- replace it). The ONLY change: the destination may be the other
-- shop's share of the same bank group when the source is this shop's
-- own share of that group, the shops are directly linked and the
-- caller is the shop admin (already required above). That is the
-- rebalancing path between the two Askari shares; the destination is
-- credited normally and the debit guard still applies to the source
-- share. Every other destination keeps the normal write gate, so
-- expense/payout/exchange/sale/bill paths (which use
-- private.finance_check_write_account directly) stay own-share-only,
-- own cash cannot be sent straight into the other shop's share, and
-- transferring FROM the other shop's share is refused. On a rebalance
-- the non-host shop's ledger leg gets a neutral description, so the
-- host share's name never appears in the other shop's ledger.
create or replace function public.transfer_funds(
  p_transfer_id text,
  p_out_tx_id text,
  p_in_tx_id text,
  p_shop_id uuid,
  p_from_account_id text,
  p_to_account_id text,
  p_amount numeric,
  p_description text default null,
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
  v_from       public.finance_accounts%rowtype;
  v_to         public.finance_accounts%rowtype;
  v_occurred   timestamptz := coalesce(p_occurred_at, now());
  v_actor_name text;
  v_actor_role text;
  v_desc       text;
  v_desc_out   text;
  v_desc_in    text;
  v_rebalance  boolean := false;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can transfer funds.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_transfer_id), '') = '' or coalesce(btrim(p_out_tx_id), '') = '' or coalesce(btrim(p_in_tx_id), '') = '' then
    raise exception 'Transfer ids are required.' using errcode = '22023';
  end if;
  if p_out_tx_id = p_in_tx_id then
    raise exception 'Transfer legs must have distinct ids.' using errcode = '22023';
  end if;
  if p_from_account_id = p_to_account_id then
    raise exception 'Source and destination accounts cannot be the same.' using errcode = '22023';
  end if;
  if p_amount is null or p_amount = 'NaN'::numeric or abs(p_amount) = 'Infinity'::numeric
     or p_amount <= 0 or p_amount <> trunc(p_amount) or p_amount >= 1000000000000 then
    raise exception 'Amount must be a whole number of rupees above 0.' using errcode = '22023';
  end if;
  if v_occurred > now() + interval '10 minutes' then
    v_occurred := now();
  end if;

  if exists (select 1 from public.finance_transactions where "transferId" = p_transfer_id) then
    return jsonb_build_object('status', 'duplicate', 'transferId', p_transfer_id);
  end if;

  v_from := private.finance_check_write_account(p_shop_id, p_from_account_id);

  select * into v_to
    from public.finance_accounts
   where id = p_to_account_id and not "isArchived";
  v_rebalance := coalesce(found
    and v_to."ownerShopId" <> p_shop_id
    and v_to."bankGroupKey" is not null
    and v_from."ownerShopId" = p_shop_id
    and v_from."bankGroupKey" is not null
    and v_from."bankGroupKey" = v_to."bankGroupKey"
    and not private.is_cashier()
    and private.are_shops_directly_linked(p_shop_id, v_to."ownerShopId"), false);
  if not v_rebalance then
    v_to := private.finance_check_write_account(p_shop_id, p_to_account_id);
  end if;

  perform 1 from public.finance_accounts
   where id in (p_from_account_id, p_to_account_id)
   order by id
   for update;

  select p.username, p.role into v_actor_name, v_actor_role from public.profiles p where p.id = v_uid;
  v_desc := coalesce(nullif(btrim(coalesce(p_description, '')), ''), v_from.name || ' -> ' || v_to.name);
  v_desc_out := v_desc;
  v_desc_in := v_desc;
  if v_rebalance then
    if v_from."ownerShopId" <> v_from."bankGroupTotalShopId" then
      v_desc_out := initcap(v_from."bankGroupKey") || ' share transfer';
    end if;
    if v_to."ownerShopId" <> v_to."bankGroupTotalShopId" then
      v_desc_in := initcap(v_to."bankGroupKey") || ' share transfer';
    end if;
  end if;

  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", description, notes,
    "referenceId", "referenceType", "actorName", "actorRole",
    "createdBy", "occurredAt", "createdAt", "updatedAt"
  )
  values
    (
      p_out_tx_id, p_shop_id, v_from."ownerShopId", p_from_account_id, p_to_account_id,
      'transferOut', 'out', p_amount, p_transfer_id, v_desc_out,
      nullif(btrim(coalesce(p_notes, '')), ''),
      p_transfer_id, 'transfer', coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, v_occurred, now(), now()
    ),
    (
      p_in_tx_id, p_shop_id, v_to."ownerShopId", p_to_account_id, p_from_account_id,
      'transferIn', 'in', p_amount, p_transfer_id, v_desc_in,
      nullif(btrim(coalesce(p_notes, '')), ''),
      p_transfer_id, 'transfer', coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, v_occurred, now(), now()
    )
  on conflict (id) do nothing;

  return jsonb_build_object('status', 'applied', 'transferId', p_transfer_id);
end;
$$;

revoke all on function public.transfer_funds(text, text, text, uuid, text, text, numeric, text, text, timestamptz)
  from public, anon;
grant execute on function public.transfer_funds(text, text, text, uuid, text, text, numeric, text, text, timestamptz)
  to authenticated;

commit;
