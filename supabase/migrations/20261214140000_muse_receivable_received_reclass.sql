-- Created by Muse (Sheru) — Muse SQL 20: Receivable Received fund source + non-cash reclassification
-- Status: Not run yet.
-- =====================================================================
-- User correction (14 Dec 2026): Hostelcity Rs 3,000 entered as Add Funds
-- "Loan Received" (source name "Hostelcity loan Receivaed") was actually a
-- receivable received. The cash/bank leg was correct and must not change:
-- no new finance transaction, no Cash/Online/Askari balance movement.
-- Only the credit side is corrected: loan liability -> receivable asset
-- reduction. This migration adds:
--   * fund source type 'receivableReceived' (future Add Funds + edit)
--   * admin-only reclassify_fund_addition RPC (loanReceived ->
--     receivableReceived, and back), blocked when liability payments or
--     charges already reference the fund, idempotent, fully audited in
--     fund_addition_reclassifications
--   * reverse_fund_reclassification RPC to undo a correction
-- The existing finance transaction text is relabelled in place (same id,
-- amount, direction, account, date) so Cash Flow classifies the receipt
-- as operating receivable collection, not financing. Balances are derived
-- from amount/direction, so relabelling cannot move any balance.
-- Additive, rerun-safe. Apply after Muse SQL 15 and 19.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regclass('public.fund_additions') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.is_cashier()') is null then
    raise exception 'apply Muse SQL 15 (Add Funds) first';
  end if;
end $$;

-- Allow the new source type, preserving existing values.
do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_catalog.pg_constraint
     where conrelid = 'public.fund_additions'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%sourceType%'
  loop
    execute format('alter table public.fund_additions drop constraint %I', v_name);
  end loop;
  alter table public.fund_additions
    add constraint fund_additions_source_type_check
    check ("sourceType" in
      ('ownerCapital','otherIncome','loanReceived','receivableReceived',
       'customerAdvance','other'));
end $$;

create table if not exists public.fund_addition_reclassifications (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  "fundAdditionId"  text not null references public.fund_additions(id),
  "fromSourceType"  text not null,
  "toSourceType"    text not null,
  "receivableType"  text check ("receivableType" is null or "receivableType" in
                      ('customer','interShop','other')),
  "counterpartyName" text,
  amount            numeric not null,
  "accountId"       text,
  "accountName"     text,
  reason            text not null,
  status            text not null default 'posted'
                      check (status in ('posted','reversed')),
  "actorName"       text,
  "createdBy"       text,
  "reversedByName"  text,
  "reversedAt"      timestamptz,
  "reverseReason"   text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now()
);
create index if not exists fund_reclass_shop_idx
  on public.fund_addition_reclassifications ("shopId", "createdAt" desc);
create index if not exists fund_reclass_fund_idx
  on public.fund_addition_reclassifications ("fundAdditionId", status);

alter table public.fund_addition_reclassifications enable row level security;
drop policy if exists fund_reclass_select on public.fund_addition_reclassifications;
create policy fund_reclass_select on public.fund_addition_reclassifications
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
  );
revoke all on table public.fund_addition_reclassifications from public, anon;
grant select on table public.fund_addition_reclassifications to authenticated;

create or replace function private.fund_source_label(p_source text)
returns text language sql immutable set search_path = '' as $$
  select case p_source
    when 'ownerCapital' then 'Owner Capital'
    when 'otherIncome' then 'Other Income'
    when 'loanReceived' then 'Loan Received'
    when 'receivableReceived' then 'Receivable Received'
    when 'customerAdvance' then 'Customer Advance'
    else 'Other Funds' end;
$$;
revoke all on function private.fund_source_label(text) from public, anon, authenticated;

create or replace function private.fund_validate(
  p_amount numeric, p_source_type text, p_source_name text, p_note text)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Fund amount must be a whole number of rupees greater than zero.'
      using errcode = '22023';
  end if;
  if p_source_type not in ('ownerCapital','otherIncome','loanReceived',
                           'receivableReceived','customerAdvance','other') then
    raise exception 'Choose a valid fund source type.' using errcode = '22023';
  end if;
  if p_source_type in ('loanReceived','receivableReceived','customerAdvance')
     and coalesce(btrim(p_source_name),'') = '' then
    raise exception 'Source name/person is required for a loan, receivable received or customer advance.'
      using errcode = '22023';
  end if;
  if p_source_type = 'other' and coalesce(btrim(p_note),'') = '' then
    raise exception 'A note is required for Other funds so admin can review the source.'
      using errcode = '22023';
  end if;
end $$;
revoke all on function private.fund_validate(numeric, text, text, text)
  from public, anon, authenticated;

-- Relabel the already-posted finance leg in place. Amount, direction,
-- account and date are untouched, so every balance stays identical.
create or replace function private.fund_relabel_leg(
  p_row public.fund_additions)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.finance_transactions set
    category = private.fund_source_label(p_row."sourceType"),
    description = 'Funds added — ' || private.fund_source_label(p_row."sourceType")
      || coalesce(' from ' || nullif(btrim(p_row."sourceName"),''), ''),
    "updatedAt" = now()
  where "referenceType" = 'fundAddition'
    and "referenceId" = p_row.id
    and direction = 'in';
end $$;
revoke all on function private.fund_relabel_leg(public.fund_additions)
  from public, anon, authenticated;

create or replace function public.reclassify_fund_addition(
  p_id text, p_shop_id uuid, p_fund_addition_id text,
  p_new_source_type text, p_reason text,
  p_receivable_type text default null,
  p_counterparty_name text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.fund_additions%rowtype;
  v_row public.fund_additions%rowtype;
  v_existing public.fund_addition_reclassifications%rowtype;
  v_actor_name text;
  v_balance_before numeric;
  v_balance_after numeric;
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin/owner can correct a fund classification.'
      using errcode = '42501';
  end if;
  if coalesce(btrim(p_id),'') = '' then
    raise exception 'Reclassification id is required.' using errcode = '22023';
  end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'A reason is required for this correction.' using errcode = '22023';
  end if;
  if p_new_source_type not in ('receivableReceived','loanReceived') then
    raise exception 'Correction is only between Loan Received and Receivable Received.'
      using errcode = '22023';
  end if;
  if p_receivable_type is not null
     and p_receivable_type not in ('customer','interShop','other') then
    raise exception 'Receivable type must be customer, interShop or other.'
      using errcode = '22023';
  end if;

  select * into v_existing
    from public.fund_addition_reclassifications where id = p_id;
  if found then
    if v_existing."shopId" <> p_shop_id then
      raise exception 'That reclassification id belongs to another shop.'
        using errcode = '42501';
    end if;
    select * into v_row from public.fund_additions
     where id = v_existing."fundAdditionId";
    return jsonb_build_object('status','duplicate',
      'reclassification', to_jsonb(v_existing), 'fundAddition', to_jsonb(v_row));
  end if;

  select * into v_old from public.fund_additions
   where id = p_fund_addition_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Fund addition not found for this shop.' using errcode = '22023';
  end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed fund addition cannot be reclassified.'
      using errcode = '22023';
  end if;
  if v_old."sourceType" = p_new_source_type then
    return jsonb_build_object('status','duplicate','fundAddition',to_jsonb(v_old));
  end if;
  if v_old."sourceType" not in ('loanReceived','receivableReceived') then
    raise exception 'Only a Loan Received / Receivable Received entry can be corrected this way. Current source: %.',
      private.fund_source_label(v_old."sourceType") using errcode = '22023';
  end if;
  -- Never strand a liability payment/charge on a receivable collection.
  if to_regclass('public.liability_payments') is not null and exists (
    select 1 from public.liability_payments
     where "shopId" = p_shop_id and "targetType" = 'fundAddition'
       and "targetId" = v_old.id and status = 'posted') then
    raise exception 'This fund already has liability payments. Reverse those payments before correcting it to a receivable.'
      using errcode = '22023';
  end if;
  if to_regclass('public.liability_charges') is not null and exists (
    select 1 from public.liability_charges
     where "shopId" = p_shop_id and "sourceType" = 'fundAddition'
       and "sourceId" = v_old.id and status = 'posted') then
    raise exception 'This fund already has liability charges. Reverse those charges before correcting it.'
      using errcode = '22023';
  end if;

  select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)
    into v_balance_before
    from public.finance_transactions where "accountId" = v_old."accountId";
  select username into v_actor_name from public.profiles where id = auth.uid();

  insert into public.fund_addition_reclassifications (
    id, "shopId", "fundAdditionId", "fromSourceType", "toSourceType",
    "receivableType", "counterpartyName", amount, "accountId", "accountName",
    reason, status, "actorName", "createdBy")
  values (
    p_id, p_shop_id, v_old.id, v_old."sourceType", p_new_source_type,
    case when p_new_source_type = 'receivableReceived'
         then coalesce(p_receivable_type,'other') end,
    nullif(btrim(coalesce(p_counterparty_name, v_old."sourceName",'')), ''),
    v_old.amount, v_old."accountId", v_old."accountName",
    btrim(p_reason), 'posted', v_actor_name, auth.uid()::text)
  returning * into v_existing;

  update public.fund_additions set
    "sourceType" = p_new_source_type,
    "sourceName" = coalesce(
      nullif(btrim(coalesce(p_counterparty_name,'')), ''), "sourceName"),
    note = nullif(btrim(concat_ws(' · ',
      nullif(btrim(coalesce(note,'')), ''),
      'Corrected ' || private.fund_source_label(v_old."sourceType")
        || ' → ' || private.fund_source_label(p_new_source_type)
        || ': ' || btrim(p_reason)
        || ' (non-cash reclassification, bank/cash unchanged)')), ''),
    revision = revision + 1,
    "updatedAt" = now()
  where id = v_old.id
  returning * into v_row;

  perform private.fund_relabel_leg(v_row);

  select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)
    into v_balance_after
    from public.finance_transactions where "accountId" = v_old."accountId";
  if v_balance_before is distinct from v_balance_after then
    raise exception 'Correction would change the account balance; rolled back.';
  end if;

  return jsonb_build_object('status','applied',
    'reclassification', to_jsonb(v_existing),
    'fundAddition', to_jsonb(v_row),
    'accountBalanceBefore', v_balance_before,
    'accountBalanceAfter', v_balance_after,
    'cashEffect', 0);
end $$;
revoke all on function public.reclassify_fund_addition(text, uuid, text, text, text, text, text)
  from public, anon;
grant execute on function public.reclassify_fund_addition(text, uuid, text, text, text, text, text)
  to authenticated;

create or replace function public.reverse_fund_reclassification(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_rec public.fund_addition_reclassifications%rowtype;
  v_row public.fund_additions%rowtype;
  v_actor_name text;
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin/owner can reverse a fund correction.'
      using errcode = '42501';
  end if;
  select * into v_rec from public.fund_addition_reclassifications
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Reclassification not found.' using errcode = '22023';
  end if;
  if v_rec.status = 'reversed' then
    select * into v_row from public.fund_additions where id = v_rec."fundAdditionId";
    return jsonb_build_object('status','duplicate',
      'reclassification', to_jsonb(v_rec), 'fundAddition', to_jsonb(v_row));
  end if;
  select * into v_row from public.fund_additions
   where id = v_rec."fundAdditionId" and "shopId" = p_shop_id for update;
  if not found or v_row.status <> 'posted' then
    raise exception 'The fund addition is missing or reversed; correction cannot be undone.'
      using errcode = '22023';
  end if;
  if v_row."sourceType" <> v_rec."toSourceType" then
    raise exception 'Fund source has changed since this correction; undo the later change first.'
      using errcode = '22023';
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  update public.fund_additions set
    "sourceType" = v_rec."fromSourceType",
    revision = revision + 1, "updatedAt" = now()
  where id = v_row.id returning * into v_row;
  perform private.fund_relabel_leg(v_row);
  update public.fund_addition_reclassifications set
    status = 'reversed', "reversedByName" = v_actor_name,
    "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')), ''),
    "updatedAt" = now()
  where id = p_id returning * into v_rec;
  return jsonb_build_object('status','applied',
    'reclassification', to_jsonb(v_rec), 'fundAddition', to_jsonb(v_row),
    'cashEffect', 0);
end $$;
revoke all on function public.reverse_fund_reclassification(text, uuid, text)
  from public, anon;
grant execute on function public.reverse_fund_reclassification(text, uuid, text)
  to authenticated;

commit;
