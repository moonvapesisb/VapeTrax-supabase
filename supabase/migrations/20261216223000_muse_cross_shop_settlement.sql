-- Created by Muse (Sheru) — Muse SQL 24: Cross-shop owner settlement adjustment
-- Status: Not run yet.
-- =====================================================================
-- Case (16 Dec 2026): Barakahu Primary Online paid Talha Rs 300
-- instead of Hostelcity. One atomic settlement, no sale/expense/profit:
--   Barakahu:   source Cash/Online -300, Hostelcity Payable -300
--               (123035 -> 122735)
--   Hostelcity: Barakahu Receivable -300 (123035 -> 122735),
--               Talha term-loan liability -300
--               (121121.36 -> 120821.36), NO Hostelcity cash/online.
--
-- General form: admin of the paying shop pays a beneficiary liability
-- (opening-entry term loan/person liability or Add Funds loan) in a
-- directly linked shop, settling the inter-shop payable/receivable by
-- the same amount. Implemented as ONE cross_shop_settlements row plus
-- the two liability_payments rows the existing Dashboard / Payables /
-- Receivables / Loans / Balance Sheet / COA code already reads:
--   * paying shop: targetType financeAccount (inter-shop payable),
--     paidFrom = source Cash/Online. Finance legs: source out,
--     inter-shop payable in (owed falls).
--   * other shop: targetType openingEntry/fundAddition (beneficiary),
--     paidFrom = inter-shop receivable account. Finance leg:
--     receivable out (asset falls). No cash/online leg in that shop.
-- So every total moves exactly once; nothing is double-counted and
-- P&L sees no expense (referenceType crossShopSettlement, type
-- adjustment). Component liability payments are guard-locked: they
-- can only be edited/reversed/deleted through the settlement RPCs.
-- Admin of paying shop only; cashier: no table, no RPC, no UI.
-- Edit/reverse/delete reverse all legs safely; create is idempotent
-- by id (same payload = duplicate, different payload = error).
-- Additive and rerun-safe. Apply after Muse SQL 23.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.balance_sheet_admin(uuid)') is null
     or to_regprocedure('private.liability_outstanding(uuid,text,text,text)') is null
     or to_regprocedure('private.finance_check_write_account(uuid,text)') is null
     or to_regprocedure('private.transfer_shop_name(uuid)') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.liability_payments') is null
     or to_regclass('public.balance_sheet_opening_entries') is null
     or to_regclass('public.fund_additions') is null
     or to_regclass('public.shop_links') is null then
    raise exception 'apply Muse SQL 19-23 (Balance Sheet/liability payments) first';
  end if;
end $$;

-- Finance ledger reference type for the four settlement legs.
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
       'fundAddition','liabilityPayment','crossShopSettlement'));
end $$;

create table if not exists public.cross_shop_settlements (
  id                      text primary key,
  "payingShopId"          uuid not null references auth.users(id),
  "otherShopId"           uuid not null references auth.users(id),
  "sourceAccountId"       text not null references public.finance_accounts(id),
  "sourceAccountName"     text,
  "interPayableAccountId" text not null references public.finance_accounts(id),
  "interPayableName"      text,
  "interReceivableAccountId" text not null references public.finance_accounts(id),
  "interReceivableName"   text,
  "beneficiaryTargetType" text not null check ("beneficiaryTargetType" in ('openingEntry','fundAddition')),
  "beneficiaryTargetId"   text not null,
  "beneficiaryLabel"      text,
  amount                  numeric not null check (amount > 0 and amount = trunc(amount)),
  "settlementDate"        timestamptz not null default now(),
  reference               text,
  note                    text,
  status                  text not null default 'posted' check (status in ('posted','reversed')),
  revision                integer not null default 1,
  "payingPaymentId"       text not null unique,
  "beneficiaryPaymentId"  text not null unique,
  "interOutstandingBefore" numeric,
  "interOutstandingAfter"  numeric,
  "beneficiaryOutstandingBefore" numeric,
  "beneficiaryOutstandingAfter"  numeric,
  "actorName"             text,
  "createdBy"             text,
  "reversedBy"            text,
  "reversedByName"        text,
  "reversedAt"            timestamptz,
  "reverseReason"         text,
  "createdAt"             timestamptz not null default now(),
  "updatedAt"             timestamptz not null default now(),
  check ("payingShopId" <> "otherShopId")
);
create index if not exists cross_shop_settlements_paying_idx
  on public.cross_shop_settlements ("payingShopId", status, "settlementDate" desc);
create index if not exists cross_shop_settlements_other_idx
  on public.cross_shop_settlements ("otherShopId", status, "settlementDate" desc);

alter table public.cross_shop_settlements enable row level security;
drop policy if exists cross_shop_settlements_select on public.cross_shop_settlements;
create policy cross_shop_settlements_select on public.cross_shop_settlements
  for select using (
    not private.is_cashier()
    and (private.legacy_is_shop_admin("payingShopId")
         or private.legacy_is_shop_admin("otherShopId"))
  );
revoke all on table public.cross_shop_settlements from public, anon;
grant select on table public.cross_shop_settlements to authenticated;

-- Component liability payments must not be edited/reversed/deleted on
-- their own (that would move one shop without the other). Settlement
-- RPCs set a transaction-local flag around their own writes.
create or replace function private.cross_shop_settlement_component_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.cross_shop_settlement', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if exists (
    select 1 from public.cross_shop_settlements s
     where s."payingPaymentId" = old.id or s."beneficiaryPaymentId" = old.id
  ) then
    raise exception 'This liability payment is part of a cross-shop settlement. Edit, reverse or delete the settlement in Manage Cash > Cross-shop Settlement so both shops move together.'
      using errcode = '22023';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function private.cross_shop_settlement_component_guard()
  from public, anon, authenticated;
drop trigger if exists liability_payments_cross_shop_guard on public.liability_payments;
create trigger liability_payments_cross_shop_guard
  before update or delete on public.liability_payments
  for each row execute function private.cross_shop_settlement_component_guard();

-- Validate a proposed settlement. p_exclude_id = settlement being
-- edited (its current legs are added back to every available amount).
create or replace function private.cross_shop_settlement_validate(
  p_paying_shop uuid, p_other_shop uuid, p_source_account_id text,
  p_beneficiary_type text, p_beneficiary_id text,
  p_amount numeric, p_date timestamptz, p_exclude_id text default null)
returns table(
  source_name text, source_balance numeric,
  inter_payable_id text, inter_payable_name text, inter_outstanding numeric,
  inter_receivable_id text, inter_receivable_name text,
  beneficiary_label text, beneficiary_outstanding numeric)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_source public.finance_accounts%rowtype;
  v_payable public.finance_accounts%rowtype;
  v_receivable public.finance_accounts%rowtype;
  v_old public.cross_shop_settlements%rowtype;
begin
  perform private.balance_sheet_admin(p_paying_shop);
  if p_other_shop is null or p_other_shop = p_paying_shop then
    raise exception 'Choose the other linked shop for the beneficiary liability.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.shop_links l
     where (l."shopA" = p_paying_shop and l."shopB" = p_other_shop)
        or (l."shopA" = p_other_shop and l."shopB" = p_paying_shop)
  ) then
    raise exception 'The two shops are not directly linked. Link them in Shop Transfers first.'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Settlement amount must be whole rupees above zero.'
      using errcode = '22023';
  end if;
  if p_date is not null and p_date > now() + interval '1 day' then
    raise exception 'Settlement date cannot be in the future.' using errcode = '22023';
  end if;
  if p_beneficiary_type not in ('openingEntry','fundAddition') then
    raise exception 'Beneficiary must be a term loan / person liability or Add Funds loan in the other shop.'
      using errcode = '22023';
  end if;
  if p_exclude_id is not null then
    select * into v_old from public.cross_shop_settlements where id = p_exclude_id;
  end if;

  v_source := private.finance_check_write_account(p_paying_shop, p_source_account_id);
  if v_source."ownerShopId" <> p_paying_shop
     or coalesce(v_source."accountClass", 'online') not in ('cash','online')
     or v_source."counterpartyShopId" is not null then
    raise exception 'Pay the settlement only from this shop Cash/Online account (Askari own share allowed for admin).'
      using errcode = '22023';
  end if;
  source_name := v_source.name;
  source_balance := v_source.balance
    + case when v_old.id is not null and v_old.status = 'posted'
             and v_old."sourceAccountId" = p_source_account_id
           then v_old.amount else 0 end;
  if p_amount > source_balance then
    raise exception 'Settlement Rs % is more than % balance Rs %.',
      p_amount, v_source.name, source_balance using errcode = '22023';
  end if;

  select * into v_payable from public.finance_accounts
   where "ownerShopId" = p_paying_shop and "counterpartyShopId" = p_other_shop
     and "accountClass" = 'currentLiability' and not "isArchived";
  if not found then
    raise exception 'No inter-shop payable account to the other shop in this shop. Record the inter-shop balance first.'
      using errcode = '22023';
  end if;
  select * into v_receivable from public.finance_accounts
   where "ownerShopId" = p_other_shop and "counterpartyShopId" = p_paying_shop
     and "accountClass" = 'otherCurrentAsset' and not "isArchived";
  if not found then
    raise exception 'No inter-shop receivable account in the other shop. Record the inter-shop balance there first.'
      using errcode = '22023';
  end if;
  inter_payable_id := v_payable.id;
  inter_payable_name := v_payable.name;
  inter_receivable_id := v_receivable.id;
  inter_receivable_name := v_receivable.name;
  inter_outstanding := round((-v_payable.balance
    + case when v_old.id is not null and v_old.status = 'posted' then v_old.amount else 0 end) * 100) / 100;
  if p_amount > inter_outstanding then
    raise exception 'Settlement Rs % is more than inter-shop payable % outstanding Rs %.',
      p_amount, v_payable.name, inter_outstanding using errcode = '22023';
  end if;
  if p_amount > round((v_receivable.balance
      + case when v_old.id is not null and v_old.status = 'posted' then v_old.amount else 0 end) * 100) / 100 then
    raise exception 'Settlement Rs % is more than % receivable Rs % in the other shop. The inter-shop balances do not match; reconcile them first.',
      p_amount, v_receivable.name, v_receivable.balance using errcode = '22023';
  end if;

  beneficiary_outstanding := private.liability_outstanding(
    p_other_shop, p_beneficiary_type, p_beneficiary_id,
    case when v_old.id is not null then v_old."beneficiaryPaymentId" end);
  if beneficiary_outstanding is null then
    raise exception 'Beneficiary liability not found in the other shop, or it is not a payable liability.'
      using errcode = '22023';
  end if;
  if p_amount > beneficiary_outstanding then
    raise exception 'Settlement Rs % is more than beneficiary liability outstanding Rs %.',
      p_amount, beneficiary_outstanding using errcode = '22023';
  end if;
  beneficiary_label := case p_beneficiary_type
    when 'openingEntry' then (select concat_ws(' — ', "accountName", "counterpartyName")
      from public.balance_sheet_opening_entries
     where id = p_beneficiary_id and "shopId" = p_other_shop)
    else (select concat_ws(' — ', "sourceType", "sourceName")
      from public.fund_additions
     where id = p_beneficiary_id and "shopId" = p_other_shop)
  end;
  return next;
end $$;
revoke all on function private.cross_shop_settlement_validate(uuid,uuid,text,text,text,numeric,timestamptz,text)
  from public, anon, authenticated;

-- Post (sign +1) or undo (sign -1) the three finance legs. Append-only
-- ledger: undo is a mirror entry, never a delete.
create or replace function private.cross_shop_settlement_apply(
  p_row public.cross_shop_settlements, p_sign integer, p_suffix text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_desc text := 'Cross-shop settlement — ' ||
    coalesce(p_row."beneficiaryLabel", 'beneficiary liability') ||
    ' (' || private.transfer_shop_name(p_row."payingShopId") || ' paid on behalf of ' ||
    private.transfer_shop_name(p_row."otherShopId") || ')';
  v_notes text := concat_ws(' · ', nullif(p_row.reference, ''), nullif(p_row.note, ''),
    'Inter-shop payable/receivable and beneficiary liability settled; no sale/expense/profit');
  v_actor text := coalesce(p_row."actorName", 'Admin');
begin
  -- Paying shop: source Cash/Online out.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'xsettle:' || p_row.id || ':source:' || p_suffix,
    p_row."payingShopId", p_row."payingShopId", p_row."sourceAccountId",
    p_row."interPayableAccountId", 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'crossShopSettlement',
    v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
  on conflict (id) do nothing;
  -- Paying shop: inter-shop payable in (owed falls).
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'xsettle:' || p_row.id || ':payable:' || p_suffix,
    p_row."payingShopId", p_row."payingShopId", p_row."interPayableAccountId",
    p_row."sourceAccountId", 'adjustment',
    case when p_sign > 0 then 'in' else 'out' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'crossShopSettlement',
    v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
  on conflict (id) do nothing;
  -- Other shop: inter-shop receivable out (asset falls). No cash leg.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'xsettle:' || p_row.id || ':receivable:' || p_suffix,
    p_row."otherShopId", p_row."otherShopId", p_row."interReceivableAccountId",
    null, 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc,
    concat_ws(' · ', v_notes, 'No cash/online movement in this shop'),
    p_row.id, 'crossShopSettlement',
    v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
  on conflict (id) do nothing;
end $$;
revoke all on function private.cross_shop_settlement_apply(public.cross_shop_settlements,integer,text)
  from public, anon, authenticated;

-- Write/refresh the two component liability_payments rows from the
-- settlement row (guard flag on). Beneficiary row paidFrom is the
-- inter-shop receivable account: that is what funded it, and the
-- label says so plainly so nobody reads it as cash paid.
create or replace function private.cross_shop_settlement_sync_payments(
  p_row public.cross_shop_settlements, p_status text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform set_config('app.cross_shop_settlement', 'on', true);
  insert into public.liability_payments (
    id,"shopId","targetType","targetId","targetLabel","paidFromAccountId",
    "paidFromAccountName",amount,"paymentDate",reference,note,status,revision,
    "outstandingBefore","outstandingAfter","actorName","createdBy",
    "reversedBy","reversedByName","reversedAt","reverseReason","updatedAt")
  values (
    p_row."payingPaymentId", p_row."payingShopId", 'financeAccount',
    p_row."interPayableAccountId",
    coalesce(p_row."interPayableName", 'Inter-shop payable') ||
      ' — cross-shop settlement',
    p_row."sourceAccountId", p_row."sourceAccountName", p_row.amount,
    p_row."settlementDate", p_row.reference,
    concat_ws(' · ', p_row.note,
      'Paid beneficiary in ' || private.transfer_shop_name(p_row."otherShopId") ||
      ': ' || coalesce(p_row."beneficiaryLabel", '')),
    p_status, p_row.revision,
    p_row."interOutstandingBefore", p_row."interOutstandingAfter",
    p_row."actorName", p_row."createdBy",
    p_row."reversedBy", p_row."reversedByName", p_row."reversedAt",
    p_row."reverseReason", now())
  on conflict (id) do update set
    "targetId" = excluded."targetId", "targetLabel" = excluded."targetLabel",
    "paidFromAccountId" = excluded."paidFromAccountId",
    "paidFromAccountName" = excluded."paidFromAccountName",
    amount = excluded.amount, "paymentDate" = excluded."paymentDate",
    reference = excluded.reference, note = excluded.note,
    status = excluded.status, revision = excluded.revision,
    "outstandingBefore" = excluded."outstandingBefore",
    "outstandingAfter" = excluded."outstandingAfter",
    "actorName" = excluded."actorName",
    "reversedBy" = excluded."reversedBy",
    "reversedByName" = excluded."reversedByName",
    "reversedAt" = excluded."reversedAt",
    "reverseReason" = excluded."reverseReason", "updatedAt" = now();
  insert into public.liability_payments (
    id,"shopId","targetType","targetId","targetLabel","paidFromAccountId",
    "paidFromAccountName",amount,"paymentDate",reference,note,status,revision,
    "outstandingBefore","outstandingAfter","actorName","createdBy",
    "reversedBy","reversedByName","reversedAt","reverseReason","updatedAt")
  values (
    p_row."beneficiaryPaymentId", p_row."otherShopId",
    p_row."beneficiaryTargetType", p_row."beneficiaryTargetId",
    p_row."beneficiaryLabel", p_row."interReceivableAccountId",
    coalesce(p_row."interReceivableName", 'Inter-shop receivable') ||
      ' (cross-shop settlement — no cash/online paid from this shop)',
    p_row.amount, p_row."settlementDate", p_row.reference,
    concat_ws(' · ', p_row.note,
      'Paid by ' || private.transfer_shop_name(p_row."payingShopId") ||
      ' from ' || coalesce(p_row."sourceAccountName", 'its Cash/Online') ||
      ' instead of this shop'),
    p_status, p_row.revision,
    p_row."beneficiaryOutstandingBefore", p_row."beneficiaryOutstandingAfter",
    p_row."actorName", p_row."createdBy",
    p_row."reversedBy", p_row."reversedByName", p_row."reversedAt",
    p_row."reverseReason", now())
  on conflict (id) do update set
    "targetType" = excluded."targetType", "targetId" = excluded."targetId",
    "targetLabel" = excluded."targetLabel",
    "paidFromAccountId" = excluded."paidFromAccountId",
    "paidFromAccountName" = excluded."paidFromAccountName",
    amount = excluded.amount, "paymentDate" = excluded."paymentDate",
    reference = excluded.reference, note = excluded.note,
    status = excluded.status, revision = excluded.revision,
    "outstandingBefore" = excluded."outstandingBefore",
    "outstandingAfter" = excluded."outstandingAfter",
    "actorName" = excluded."actorName",
    "reversedBy" = excluded."reversedBy",
    "reversedByName" = excluded."reversedByName",
    "reversedAt" = excluded."reversedAt",
    "reverseReason" = excluded."reverseReason", "updatedAt" = now();
  perform set_config('app.cross_shop_settlement', '', true);
end $$;
revoke all on function private.cross_shop_settlement_sync_payments(public.cross_shop_settlements,text)
  from public, anon, authenticated;

create or replace function public.create_cross_shop_settlement(
  p_id text, p_paying_shop_id uuid, p_other_shop_id uuid,
  p_source_account_id text, p_beneficiary_type text, p_beneficiary_id text,
  p_amount numeric, p_settlement_date timestamptz default now(),
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.cross_shop_settlements%rowtype;
  v_check record;
  v_date timestamptz := coalesce(p_settlement_date, now());
begin
  perform private.balance_sheet_admin(p_paying_shop_id);
  if coalesce(btrim(p_id), '') = '' then
    raise exception 'Settlement id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.cross_shop_settlements where id = p_id;
  if found then
    if v_row."payingShopId" = p_paying_shop_id
       and v_row."otherShopId" = p_other_shop_id
       and v_row."sourceAccountId" = p_source_account_id
       and v_row."beneficiaryTargetType" = p_beneficiary_type
       and v_row."beneficiaryTargetId" = p_beneficiary_id
       and v_row.amount = p_amount then
      return jsonb_build_object('status','duplicate','settlement',to_jsonb(v_row));
    end if;
    raise exception 'That settlement id already exists with different details.'
      using errcode = '22023';
  end if;
  select * into v_check from private.cross_shop_settlement_validate(
    p_paying_shop_id, p_other_shop_id, p_source_account_id,
    p_beneficiary_type, p_beneficiary_id, p_amount, v_date, null);
  perform 1 from public.finance_accounts
   where id in (p_source_account_id, v_check.inter_payable_id,
                v_check.inter_receivable_id)
   order by id for update;
  insert into public.cross_shop_settlements (
    id,"payingShopId","otherShopId","sourceAccountId","sourceAccountName",
    "interPayableAccountId","interPayableName",
    "interReceivableAccountId","interReceivableName",
    "beneficiaryTargetType","beneficiaryTargetId","beneficiaryLabel",
    amount,"settlementDate",reference,note,status,revision,
    "payingPaymentId","beneficiaryPaymentId",
    "interOutstandingBefore","interOutstandingAfter",
    "beneficiaryOutstandingBefore","beneficiaryOutstandingAfter",
    "actorName","createdBy")
  values (
    p_id, p_paying_shop_id, p_other_shop_id, p_source_account_id,
    v_check.source_name, v_check.inter_payable_id, v_check.inter_payable_name,
    v_check.inter_receivable_id, v_check.inter_receivable_name,
    p_beneficiary_type, p_beneficiary_id, v_check.beneficiary_label,
    p_amount, v_date,
    nullif(btrim(coalesce(p_reference,'')), ''),
    nullif(btrim(coalesce(p_note,'')), ''),
    'posted', 1,
    'xsettle-pay:' || p_id, 'xsettle-ben:' || p_id,
    v_check.inter_outstanding,
    round((v_check.inter_outstanding - p_amount) * 100) / 100,
    v_check.beneficiary_outstanding,
    round((v_check.beneficiary_outstanding - p_amount) * 100) / 100,
    private.balance_sheet_actor(), auth.uid()::text)
  returning * into v_row;
  perform private.cross_shop_settlement_sync_payments(v_row, 'posted');
  perform private.cross_shop_settlement_apply(v_row, 1, 'r1');
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.create_cross_shop_settlement(text,uuid,uuid,text,text,text,numeric,timestamptz,text,text)
  from public, anon;
grant execute on function public.create_cross_shop_settlement(text,uuid,uuid,text,text,text,numeric,timestamptz,text,text)
  to authenticated;

create or replace function public.update_cross_shop_settlement(
  p_id text, p_paying_shop_id uuid, p_source_account_id text,
  p_beneficiary_type text, p_beneficiary_id text, p_amount numeric,
  p_settlement_date timestamptz default now(),
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.cross_shop_settlements%rowtype;
  v_row public.cross_shop_settlements%rowtype;
  v_check record;
begin
  perform private.balance_sheet_admin(p_paying_shop_id);
  select * into v_old from public.cross_shop_settlements
   where id = p_id and "payingShopId" = p_paying_shop_id for update;
  if not found then
    raise exception 'Cross-shop settlement not found in this shop (edit it from the paying shop).'
      using errcode = '22023';
  end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed settlement cannot be edited.' using errcode = '22023';
  end if;
  select * into v_check from private.cross_shop_settlement_validate(
    p_paying_shop_id, v_old."otherShopId", p_source_account_id,
    p_beneficiary_type, p_beneficiary_id, p_amount,
    coalesce(p_settlement_date, v_old."settlementDate"), p_id);
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('cross_shop_settlements', v_old.id, p_paying_shop_id,
          to_jsonb(v_old), auth.uid(), 'before cross-shop settlement edit'),
         ('cross_shop_settlements', v_old.id, v_old."otherShopId",
          to_jsonb(v_old), auth.uid(), 'before cross-shop settlement edit (other shop)');
  perform private.cross_shop_settlement_apply(
    v_old, -1, 'undo-r' || v_old.revision::text);
  update public.cross_shop_settlements set
    "sourceAccountId" = p_source_account_id,
    "sourceAccountName" = v_check.source_name,
    "interPayableAccountId" = v_check.inter_payable_id,
    "interPayableName" = v_check.inter_payable_name,
    "interReceivableAccountId" = v_check.inter_receivable_id,
    "interReceivableName" = v_check.inter_receivable_name,
    "beneficiaryTargetType" = p_beneficiary_type,
    "beneficiaryTargetId" = p_beneficiary_id,
    "beneficiaryLabel" = v_check.beneficiary_label,
    amount = p_amount,
    "settlementDate" = coalesce(p_settlement_date, "settlementDate"),
    reference = nullif(btrim(coalesce(p_reference,'')), ''),
    note = nullif(btrim(coalesce(p_note,'')), ''),
    revision = revision + 1,
    "interOutstandingBefore" = v_check.inter_outstanding,
    "interOutstandingAfter" = round((v_check.inter_outstanding - p_amount) * 100) / 100,
    "beneficiaryOutstandingBefore" = v_check.beneficiary_outstanding,
    "beneficiaryOutstandingAfter" = round((v_check.beneficiary_outstanding - p_amount) * 100) / 100,
    "actorName" = private.balance_sheet_actor(), "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.cross_shop_settlement_sync_payments(v_row, 'posted');
  perform private.cross_shop_settlement_apply(v_row, 1, 'r' || v_row.revision::text);
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.update_cross_shop_settlement(text,uuid,text,text,text,numeric,timestamptz,text,text)
  from public, anon;
grant execute on function public.update_cross_shop_settlement(text,uuid,text,text,text,numeric,timestamptz,text,text)
  to authenticated;

create or replace function public.reverse_cross_shop_settlement(
  p_id text, p_paying_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.cross_shop_settlements%rowtype;
begin
  perform private.balance_sheet_admin(p_paying_shop_id);
  select * into v_row from public.cross_shop_settlements
   where id = p_id and "payingShopId" = p_paying_shop_id for update;
  if not found then
    raise exception 'Cross-shop settlement not found in this shop (reverse it from the paying shop).'
      using errcode = '22023';
  end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','settlement',to_jsonb(v_row));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('cross_shop_settlements', v_row.id, p_paying_shop_id, to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'cross-shop settlement reversed')),
         ('cross_shop_settlements', v_row.id, v_row."otherShopId", to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'cross-shop settlement reversed (other shop)'));
  perform private.cross_shop_settlement_apply(
    v_row, -1, 'reverse-r' || v_row.revision::text);
  update public.cross_shop_settlements set
    status = 'reversed', "reversedBy" = auth.uid()::text,
    "reversedByName" = private.balance_sheet_actor(), "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')), ''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.cross_shop_settlement_sync_payments(v_row, 'reversed');
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_cross_shop_settlement(text,uuid,text) from public, anon;
grant execute on function public.reverse_cross_shop_settlement(text,uuid,text) to authenticated;

create or replace function public.delete_cross_shop_settlement(
  p_id text, p_paying_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.cross_shop_settlements%rowtype;
begin
  perform private.balance_sheet_admin(p_paying_shop_id);
  select * into v_row from public.cross_shop_settlements
   where id = p_id and "payingShopId" = p_paying_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row.status = 'posted' then
    perform private.cross_shop_settlement_apply(
      v_row, -1, 'delete-r' || v_row.revision::text);
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('cross_shop_settlements', v_row.id, p_paying_shop_id, to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'cross-shop settlement deleted')),
         ('cross_shop_settlements', v_row.id, v_row."otherShopId", to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'cross-shop settlement deleted (other shop)'));
  perform set_config('app.cross_shop_settlement', 'on', true);
  delete from public.liability_payments
   where id in (v_row."payingPaymentId", v_row."beneficiaryPaymentId");
  perform set_config('app.cross_shop_settlement', '', true);
  delete from public.cross_shop_settlements where id = p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_cross_shop_settlement(text,uuid,text) from public, anon;
grant execute on function public.delete_cross_shop_settlement(text,uuid,text) to authenticated;

-- Options for the Manage Cash modal + history (either side, admin).
create or replace function public.get_cross_shop_settlement_options(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  perform private.balance_sheet_admin(p_shop_id);
  with others as (
    select case when l."shopA" = p_shop_id then l."shopB" else l."shopA" end as shop_id
      from public.shop_links l
     where l."shopA" = p_shop_id or l."shopB" = p_shop_id
  )
  select jsonb_build_object(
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
    'otherShops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'shopId', o.shop_id,
        'shopName', private.transfer_shop_name(o.shop_id),
        'interPayable', (
          select jsonb_build_object('id', a.id, 'name', a.name,
                                    'outstanding', round((-a.balance) * 100) / 100)
            from public.finance_accounts a
           where a."ownerShopId" = p_shop_id
             and a."counterpartyShopId" = o.shop_id
             and a."accountClass" = 'currentLiability' and not a."isArchived"),
        'interReceivable', (
          select jsonb_build_object('id', a.id, 'name', a.name,
                                    'outstanding', round(a.balance * 100) / 100)
            from public.finance_accounts a
           where a."ownerShopId" = o.shop_id
             and a."counterpartyShopId" = p_shop_id
             and a."accountClass" = 'otherCurrentAsset' and not a."isArchived"),
        'beneficiaries', coalesce((
          select jsonb_agg(x order by x->>'label') from (
            select jsonb_build_object(
              'targetType', 'openingEntry', 'targetId', e.id,
              'label', concat_ws(' — ', e."accountName", e."counterpartyName"),
              'category', case when e."accountType" = 'loanPayable'
                               and e.section = 'nonCurrentLiabilities'
                            then 'Long-term Loans / Term Loans'
                            when e."accountType" = 'loanPayable'
                            then 'Current Loans / Loan Payable'
                            else 'Person / manual liability' end,
              'outstanding', private.liability_outstanding(o.shop_id, 'openingEntry', e.id, null)
            ) as x
              from public.balance_sheet_opening_entries e
             where e."shopId" = o.shop_id and e.status = 'posted'
               and e.section in ('currentLiabilities','nonCurrentLiabilities')
               and e."accountType" not in
                   ('interShopPayable','interShopPayableAdjustment',
                    'interShopReceivable','interShopReceivableAdjustment')
            union all
            select jsonb_build_object(
              'targetType', 'fundAddition', 'targetId', f.id,
              'label', concat_ws(' — ', f."sourceType", f."sourceName"),
              'category', 'Add Funds loan / liability',
              'outstanding', private.liability_outstanding(o.shop_id, 'fundAddition', f.id, null)
            )
              from public.fund_additions f
             where f."shopId" = o.shop_id and f.status = 'posted'
               and f."sourceType" in ('loanReceived','customerAdvance','other')
          ) ben
          where (ben.x->>'outstanding')::numeric > 0
        ), '[]'::jsonb)
      ) order by private.transfer_shop_name(o.shop_id))
        from others o
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(to_jsonb(s) || jsonb_build_object(
        'payingShopName', private.transfer_shop_name(s."payingShopId"),
        'otherShopName', private.transfer_shop_name(s."otherShopId"),
        'isPayingShop', s."payingShopId" = p_shop_id)
        order by s."settlementDate" desc, s."createdAt" desc)
        from public.cross_shop_settlements s
       where s."payingShopId" = p_shop_id or s."otherShopId" = p_shop_id
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_cross_shop_settlement_options(uuid) from public, anon;
grant execute on function public.get_cross_shop_settlement_options(uuid) to authenticated;

commit;
