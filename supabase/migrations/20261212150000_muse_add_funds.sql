-- Created by Muse (Sheru) — Muse SQL 15: Add Funds (owner capital / other income / loan / customer advance)
-- Status: NOT RUN YET. Run in Supabase before deploying the matching app build.
-- =====================================================================
-- Add Funds (user, 13 Dec 2026): prominent admin-only way to add money
-- into a Cash/Online account. Cashiers get no Add Funds button/history
-- and the RPCs refuse them, so cash cannot be created from cash login.
-- Accounting source types:
--   ownerCapital    -> Balance Sheet equity, NOT P&L
--   otherIncome     -> P&L Other Income (read by ProfitLossReport)
--   loanReceived    -> Balance Sheet liability, NOT P&L
--   customerAdvance -> Balance Sheet liability, NOT P&L
--   other           -> note required; admin-review bucket, NOT P&L
-- Money posts as finance_transactions adjustment/in with
-- referenceType='fundAddition', so balances, Dashboard own-shop totals,
-- daily-report cash equivalents and day-end reconciliation all include
-- it. Breakdown gains a separate fundsAdded line (excluded from generic
-- adjustments). Edit/reverse/delete post compensating legs + audit
-- snapshots; duplicate create id is idempotent. Additive, rerun-safe.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.is_cashier()') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.cash_reconciliations') is null then
    raise exception 'apply earlier security + finance + Muse SQL 11/13 migrations first';
  end if;
end $$;

-- Allow fundAddition reference type, preserving SQL 11 types.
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
       'fundAddition'));
end $$;

create table if not exists public.fund_additions (
  id              text primary key,
  "shopId"        uuid not null references auth.users(id),
  "accountId"     text not null references public.finance_accounts(id),
  "accountName"   text,
  amount          numeric not null check (amount > 0 and amount = trunc(amount)),
  "sourceType"    text not null check ("sourceType" in
                    ('ownerCapital','otherIncome','loanReceived','customerAdvance','other')),
  "sourceName"    text,
  reference       text,
  note            text,
  status          text not null default 'posted' check (status in ('posted','reversed')),
  revision        integer not null default 1,
  "financeTxId"   text,
  "reversalTxId"  text,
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
create index if not exists fund_additions_shop_date_idx
  on public.fund_additions ("shopId", "occurredAt" desc);
create index if not exists fund_additions_shop_source_idx
  on public.fund_additions ("shopId", "sourceType", status);

alter table public.cash_reconciliations
  add column if not exists "fundsAdded" numeric not null default 0;

alter table public.fund_additions enable row level security;
drop policy if exists fund_additions_select on public.fund_additions;
create policy fund_additions_select on public.fund_additions
  for select using (
    private.is_shop_member("shopId") and not private.is_cashier()
  );
revoke all on table public.fund_additions from public, anon;
grant select on table public.fund_additions to authenticated;

create or replace function private.fund_source_label(p_source text)
returns text language sql immutable set search_path = '' as $$
  select case p_source
    when 'ownerCapital' then 'Owner Capital'
    when 'otherIncome' then 'Other Income'
    when 'loanReceived' then 'Loan Received'
    when 'customerAdvance' then 'Customer Advance'
    else 'Other Funds' end;
$$;
revoke all on function private.fund_source_label(text) from public, anon, authenticated;

create or replace function private.fund_admin_account(p_shop uuid, p_account_id text)
returns public.finance_accounts
language plpgsql stable security definer set search_path = '' as $$
declare v_acc public.finance_accounts%rowtype;
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop) then
    raise exception 'Only the shop admin/owner can add funds. Cashiers cannot add funds.'
      using errcode = '42501';
  end if;
  select * into v_acc from public.finance_accounts where id = p_account_id;
  if not found or v_acc."isArchived" then
    raise exception 'Account not found or archived.' using errcode = '22023';
  end if;
  if v_acc."ownerShopId" <> p_shop then
    raise exception 'Add Funds is for this shop''s own Cash/Online accounts only.'
      using errcode = '42501';
  end if;
  if coalesce(v_acc."accountClass",
       case when v_acc.type = 'shopCash' then 'cash' else 'online' end)
       not in ('cash','online') then
    raise exception '% is not a Cash or Online account. Funds cannot be added to receivable/payable accounts.', v_acc.name
      using errcode = '22023';
  end if;
  return v_acc;
end $$;
revoke all on function private.fund_admin_account(uuid, text) from public, anon, authenticated;

create or replace function private.fund_validate(
  p_amount numeric, p_source_type text, p_source_name text, p_note text)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Fund amount must be a whole number of rupees greater than zero.'
      using errcode = '22023';
  end if;
  if p_source_type not in ('ownerCapital','otherIncome','loanReceived','customerAdvance','other') then
    raise exception 'Choose a valid fund source type.' using errcode = '22023';
  end if;
  if p_source_type in ('loanReceived','customerAdvance')
     and coalesce(btrim(p_source_name),'') = '' then
    raise exception 'Source name/person is required for a loan or customer advance.'
      using errcode = '22023';
  end if;
  if p_source_type = 'other' and coalesce(btrim(p_note),'') = '' then
    raise exception 'A note is required for Other funds so admin can review the source.'
      using errcode = '22023';
  end if;
end $$;
revoke all on function private.fund_validate(numeric, text, text, text) from public, anon, authenticated;

create or replace function private.fund_post_leg(
  p_row public.fund_additions, p_direction text, p_suffix text,
  p_actor_name text, p_actor_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_tx_id text := p_row.id || p_suffix;
begin
  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", type, direction, amount,
    category, "paidTo", description, notes, "referenceId", "referenceType",
    "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
  values (
    v_tx_id, p_row."shopId", p_row."shopId", p_row."accountId",
    'adjustment', p_direction, p_row.amount,
    private.fund_source_label(p_row."sourceType"),
    nullif(btrim(coalesce(p_row."sourceName",'')), ''),
    case when p_direction = 'in'
      then 'Funds added — ' || private.fund_source_label(p_row."sourceType")
           || coalesce(' from ' || nullif(btrim(p_row."sourceName"),''), '')
      else 'Funds added reversal — ' || private.fund_source_label(p_row."sourceType")
           || coalesce(' from ' || nullif(btrim(p_row."sourceName"),''), '') end,
    nullif(btrim(concat_ws(' · ',
      nullif(btrim(coalesce(p_row.reference,'')), ''),
      nullif(btrim(coalesce(p_row.note,'')), ''))), ''),
    p_row.id, 'fundAddition',
    p_actor_name, 'admin', p_actor_id::text,
    case when p_direction = 'in' then p_row."occurredAt" else now() end,
    now(), now())
  on conflict (id) do nothing;
  return v_tx_id;
end $$;
revoke all on function private.fund_post_leg(public.fund_additions, text, text, text, uuid)
  from public, anon, authenticated;

create or replace function public.create_fund_addition(
  p_id text, p_shop_id uuid, p_account_id text, p_amount numeric,
  p_source_type text, p_source_name text default null,
  p_reference text default null, p_note text default null,
  p_occurred_at timestamptz default now())
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_acc public.finance_accounts%rowtype;
  v_row public.fund_additions%rowtype;
  v_actor_name text;
begin
  v_acc := private.fund_admin_account(p_shop_id, p_account_id);
  perform private.fund_validate(p_amount, p_source_type, p_source_name, p_note);
  if coalesce(btrim(p_id),'') = '' then
    raise exception 'Fund addition id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.fund_additions where id = p_id;
  if found then
    if v_row."shopId" <> p_shop_id then
      raise exception 'That fund addition id belongs to another shop.' using errcode = '42501';
    end if;
    return jsonb_build_object('status','duplicate','fundAddition',to_jsonb(v_row));
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  insert into public.fund_additions (
    id, "shopId", "accountId", "accountName", amount, "sourceType",
    "sourceName", reference, note, status, revision, "actorName",
    "actorRole", "createdBy", "occurredAt")
  values (
    p_id, p_shop_id, v_acc.id, v_acc.name, p_amount, p_source_type,
    nullif(btrim(coalesce(p_source_name,'')), ''),
    nullif(btrim(coalesce(p_reference,'')), ''),
    nullif(btrim(coalesce(p_note,'')), ''),
    'posted', 1, v_actor_name, 'admin', auth.uid()::text,
    coalesce(p_occurred_at, now()))
  returning * into v_row;
  update public.fund_additions
     set "financeTxId" = private.fund_post_leg(v_row, 'in', ':in', v_actor_name, auth.uid()),
         "updatedAt" = now()
   where id = v_row.id
  returning * into v_row;
  return jsonb_build_object('status','applied','fundAddition',to_jsonb(v_row));
end $$;
revoke all on function public.create_fund_addition(text, uuid, text, numeric, text, text, text, text, timestamptz) from public, anon;
grant execute on function public.create_fund_addition(text, uuid, text, numeric, text, text, text, text, timestamptz) to authenticated;

create or replace function public.update_fund_addition(
  p_id text, p_shop_id uuid, p_account_id text, p_amount numeric,
  p_source_type text, p_source_name text default null,
  p_reference text default null, p_note text default null,
  p_occurred_at timestamptz default now())
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_acc public.finance_accounts%rowtype;
  v_old public.fund_additions%rowtype;
  v_row public.fund_additions%rowtype;
  v_actor_name text;
begin
  v_acc := private.fund_admin_account(p_shop_id, p_account_id);
  perform private.fund_validate(p_amount, p_source_type, p_source_name, p_note);
  select * into v_old from public.fund_additions
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Fund addition not found.' using errcode = '22023'; end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed fund addition cannot be edited. Add a new entry instead.'
      using errcode = '22023';
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
  values ('fund_additions', v_old.id, p_shop_id, to_jsonb(v_old), auth.uid(),
          'before fund addition edit');
  perform private.fund_post_leg(
    v_old, 'out', ':edit-rev:' || v_old.revision::text, v_actor_name, auth.uid());
  update public.fund_additions set
    "accountId" = v_acc.id, "accountName" = v_acc.name, amount = p_amount,
    "sourceType" = p_source_type,
    "sourceName" = nullif(btrim(coalesce(p_source_name,'')), ''),
    reference = nullif(btrim(coalesce(p_reference,'')), ''),
    note = nullif(btrim(coalesce(p_note,'')), ''),
    "occurredAt" = coalesce(p_occurred_at, "occurredAt"),
    revision = revision + 1, "updatedAt" = now()
  where id = p_id returning * into v_row;
  update public.fund_additions
     set "financeTxId" = private.fund_post_leg(
           v_row, 'in', ':in:' || v_row.revision::text, v_actor_name, auth.uid()),
         "updatedAt" = now()
   where id = v_row.id returning * into v_row;
  return jsonb_build_object('status','applied','fundAddition',to_jsonb(v_row));
end $$;
revoke all on function public.update_fund_addition(text, uuid, text, numeric, text, text, text, text, timestamptz) from public, anon;
grant execute on function public.update_fund_addition(text, uuid, text, numeric, text, text, text, text, timestamptz) to authenticated;

create or replace function public.reverse_fund_addition(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.fund_additions%rowtype; v_actor_name text;
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin/owner can reverse added funds.' using errcode = '42501';
  end if;
  select * into v_row from public.fund_additions
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then raise exception 'Fund addition not found.' using errcode = '22023'; end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','fundAddition',to_jsonb(v_row));
  end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  update public.fund_additions set
    status = 'reversed',
    "reversalTxId" = private.fund_post_leg(v_row, 'out', ':rev', v_actor_name, auth.uid()),
    "reversedBy" = auth.uid()::text, "reversedByName" = v_actor_name,
    "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')), ''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','fundAddition',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_fund_addition(text, uuid, text) from public, anon;
grant execute on function public.reverse_fund_addition(text, uuid, text) to authenticated;

create or replace function public.delete_fund_addition(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.fund_additions%rowtype; v_actor_name text;
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin/owner can delete added funds.' using errcode = '42501';
  end if;
  select * into v_row from public.fund_additions
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  select username into v_actor_name from public.profiles where id = auth.uid();
  if v_row.status = 'posted' then
    perform private.fund_post_leg(v_row, 'out', ':delete-rev', v_actor_name, auth.uid());
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", reason)
  values ('fund_additions', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
          coalesce(nullif(btrim(coalesce(p_reason,'')), ''), 'fund addition deleted'));
  delete from public.fund_additions where id = p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_fund_addition(text, uuid, text) from public, anon;
grant execute on function public.delete_fund_addition(text, uuid, text) to authenticated;

-- Day-end breakdown: fundsAdded as its own line. Based on the SQL 13
-- version (owner-account redaction preserved); generic adjustments now
-- exclude fundAddition legs so nothing double-counts.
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
    'fundsAdded', coalesce(sum(case when direction = 'in' then amount else -amount end)
      filter (where "referenceType" = 'fundAddition'), 0),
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
      filter (where type in ('adjustment','opening')
              and coalesce("referenceType",'') <> 'fundAddition'), 0),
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

-- Snapshot fundsAdded onto submitted reconciliations from breakdown JSON.
create or replace function private.cash_recon_funds_added_snapshot()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new."fundsAdded" := coalesce((new.breakdown->>'fundsAdded')::numeric, new."fundsAdded", 0);
  return new;
end $$;
revoke all on function private.cash_recon_funds_added_snapshot() from public, anon, authenticated;
drop trigger if exists cash_reconciliations_funds_added_snapshot on public.cash_reconciliations;
create trigger cash_reconciliations_funds_added_snapshot
  before insert or update on public.cash_reconciliations
  for each row execute function private.cash_recon_funds_added_snapshot();

commit;
