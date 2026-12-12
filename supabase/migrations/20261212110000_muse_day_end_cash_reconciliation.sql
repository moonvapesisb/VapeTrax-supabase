-- Created by Muse (Sheru) — Muse SQL 11
-- Status: NOT RUN YET in Supabase. Run this file in Supabase before/with the Account Reconciliation UI deploy, then update this line + MUSE_SQL_INDEX.md.
-- =====================================================================
-- Account Reconciliation section (user, 12 Dec 2026):
--   * Day-end Cash Reconciliation: opening cash + today cash sale +
--     credit received + customer cash + transfers - expenses - payouts
--     = closing cash should be; shopkeeper enters counted cash, sees
--     short/excess difference, can submit WITH the difference (reason
--     required). On submit an adjustment posts so Shop Cash equals the
--     counted cash and next-day opening is correct. The difference
--     stays visible in history / P&L / daily report, never hidden.
--   * Customer Cash Exchange: customer needs cash -> shop gives cash,
--     customer transfers online to any available online account (all
--     own + shared Online-class accounts listed), and the reverse.
--     Equal amounts: no sale/expense/profit. Differing amounts: the
--     gain is Other Income (P&L), the shortfall an expense row.
-- P&L mapping: cash shortage = non-cash expense row 'Cash Shortage'
-- (paidFromAccountId null, so cash is not double-counted; the finance
-- adjustment already moved Shop Cash). Cash excess + exchange fee gain
-- = Other Income read from these tables by the P&L report. Exchange
-- fee shortfall = non-cash expense row 'Cash Exchange Fee'.
-- Additive + rerun-safe. One transaction.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null then
    raise exception 'apply earlier security + finance migrations first';
  end if;
end $$;

-- Finance ledger: allow the two new reference types. The unique index
-- on (referenceType, referenceId) only covers credit/opening/adjustment,
-- so edit/reversal legs for these types are allowed.
do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_constraint
     where conrelid = 'public.finance_transactions'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%referenceType%'
  loop
    execute format('alter table public.finance_transactions drop constraint %I', v_name);
  end loop;
  alter table public.finance_transactions
    add constraint finance_transactions_reference_type_check
    check ("referenceType" is null or "referenceType" in
      ('sale','saleReversal','transfer','payout','expense','expenseReversal',
       'credit','opening','adjustment','cashReconciliation','customerCashExchange'));
end $$;

alter table public.expenses
  add column if not exists "cashReconciliationId" text,
  add column if not exists "customerCashExchangeId" text;

create table if not exists public.cash_reconciliations (
  id                    text primary key,
  "shopId"              uuid not null references auth.users(id),
  "businessDate"        date not null,
  "accountId"           text not null references public.finance_accounts(id),
  "accountName"         text,
  "openingBalance"      numeric not null default 0,
  "cashSales"           numeric not null default 0,
  "splitCashSales"      numeric not null default 0,
  "onlineSalesInfo"     numeric not null default 0,
  "creditCashReceived"  numeric not null default 0,
  "customerCashIn"      numeric not null default 0,
  "customerCashOut"     numeric not null default 0,
  "transfersIn"         numeric not null default 0,
  "transfersOut"        numeric not null default 0,
  "cashExpenses"        numeric not null default 0,
  "cashBillPayments"    numeric not null default 0,
  "expenseReversals"    numeric not null default 0,
  payouts               numeric not null default 0,
  returns               numeric not null default 0,
  adjustments           numeric not null default 0,
  "otherIn"             numeric not null default 0,
  "otherOut"            numeric not null default 0,
  "expectedClosing"     numeric not null default 0,
  "countedClosing"      numeric not null check ("countedClosing" >= 0),
  difference            numeric not null default 0,
  denominations         jsonb,
  reason                text,
  note                  text,
  breakdown             jsonb,
  status                text not null default 'submitted'
                        check (status in ('submitted','approved','reversed')),
  revision              integer not null default 1,
  "adjustmentTxId"      text,
  "expenseId"           text,
  "submittedBy"         text,
  "submittedByName"     text,
  "submittedByRole"     text,
  "submittedAt"         timestamptz not null default now(),
  "approvedBy"          text,
  "approvedByName"      text,
  "approvedAt"          timestamptz,
  "reversedBy"          text,
  "reversedByName"      text,
  "reversedAt"          timestamptz,
  "reverseReason"       text,
  "createdAt"           timestamptz not null default now(),
  "updatedAt"           timestamptz not null default now()
);
create unique index if not exists cash_reconciliations_active_uidx
  on public.cash_reconciliations ("shopId", "businessDate", "accountId")
  where status in ('submitted','approved');
create index if not exists cash_reconciliations_shop_date_idx
  on public.cash_reconciliations ("shopId", "businessDate" desc);

create table if not exists public.customer_cash_exchanges (
  id                text primary key,
  "shopId"          uuid not null references auth.users(id),
  direction         text not null
                    check (direction in ('giveCashReceiveOnline','receiveCashSendOnline')),
  "cashAccountId"   text not null references public.finance_accounts(id),
  "cashAccountName" text,
  "onlineAccountId" text not null references public.finance_accounts(id),
  "onlineAccountName" text,
  "cashAmount"      numeric not null check ("cashAmount" > 0),
  "onlineAmount"    numeric not null check ("onlineAmount" > 0),
  "feeAmount"       numeric not null default 0,
  "customerName"    text,
  "customerPhone"   text,
  reference         text,
  note              text,
  status            text not null default 'posted'
                    check (status in ('posted','reversed')),
  "cashTxId"        text,
  "onlineTxId"      text,
  "expenseId"       text,
  "actorName"       text,
  "actorRole"       text,
  "createdBy"       text,
  "occurredAt"      timestamptz not null default now(),
  "reversedBy"      text,
  "reversedByName"  text,
  "reversedAt"      timestamptz,
  "reverseReason"   text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now()
);
create index if not exists customer_cash_exchanges_shop_idx
  on public.customer_cash_exchanges ("shopId", "occurredAt" desc);

alter table public.cash_reconciliations enable row level security;
alter table public.customer_cash_exchanges enable row level security;
drop policy if exists cash_reconciliations_select on public.cash_reconciliations;
create policy cash_reconciliations_select on public.cash_reconciliations
  for select using (private.is_shop_member("shopId"));
drop policy if exists customer_cash_exchanges_select on public.customer_cash_exchanges;
create policy customer_cash_exchanges_select on public.customer_cash_exchanges
  for select using (private.is_shop_member("shopId"));
revoke all on table public.cash_reconciliations, public.customer_cash_exchanges
  from public, anon;
grant select on table public.cash_reconciliations, public.customer_cash_exchanges
  to authenticated;

-- Direct edit/delete of the P&L expense rows is blocked; use the
-- reconciliation / exchange reverse-edit flow so money reverses too.
create or replace function private.guard_reconciliation_expense()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (old."cashReconciliationId" is not null or old."customerCashExchangeId" is not null)
     and coalesce(current_setting('app.reconciliation_reversal', true), '') <> '1' then
    raise exception 'This expense belongs to Account Reconciliation (cash shortage / exchange fee). Reverse or edit it from the Account Reconciliation section so the cash adjustment reverses with it.'
      using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_reconciliation_expense() from public, anon, authenticated;
drop trigger if exists expenses_reconciliation_guard on public.expenses;
create trigger expenses_reconciliation_guard
  before update or delete on public.expenses
  for each row execute function private.guard_reconciliation_expense();

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function private.recon_actor()
returns table (actor_id uuid, actor_name text, actor_role text)
language sql stable security definer set search_path = '' as $$
  select auth.uid(), p.username, p.role from public.profiles p where p.id = auth.uid();
$$;
revoke all on function private.recon_actor() from public, anon, authenticated;

-- Cash account for reconciliation / exchange: own shop Cash-class only.
-- Cashier: Shop Cash only. Admin: any own Cash-class account.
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
  if private.is_cashier() and v_acc.type <> 'shopCash' then
    raise exception 'Cashiers can only reconcile Shop Cash.' using errcode = '42501';
  end if;
  return v_acc;
end $$;
revoke all on function private.recon_cash_account(uuid, text) from public, anon, authenticated;

-- Online account for exchange: ALL available Online-class accounts —
-- own shop any scope, plus shared-linked accounts of the linked shop.
-- Cashier may use them ONLY through the exchange RPC.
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
  if v_acc."ownerShopId" = p_shop then return v_acc; end if;
  if v_acc."shareScope" = 'sharedLinked'
     and private.are_shops_directly_linked(p_shop, v_acc."ownerShopId") then
    return v_acc;
  end if;
  raise exception 'That online account belongs to the other shop and is not shared with this shop.'
    using errcode = '42501';
end $$;
revoke all on function private.recon_online_account(uuid, text) from public, anon, authenticated;

-- Accounts the exchange / reconciliation UI may offer, with balances.
-- Cashier RLS hides online accounts, so this RPC is the list source.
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
        'accountClass', 'cash', 'shareScope', a."shareScope",
        'ownerShopId', a."ownerShopId", 'isOwnShop', true)
        order by (a.type = 'shopCash') desc, a.name)
      from public.finance_accounts a
      where a."ownerShopId" = p_shop_id and not a."isArchived"
        and coalesce(a."accountClass", case when a.type = 'shopCash' then 'cash' else 'online' end) = 'cash'
        and (not v_cashier or a.type = 'shopCash')), '[]'::jsonb),
    'onlineAccounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'type', a.type, 'balance', a.balance,
        'accountClass', 'online', 'shareScope', a."shareScope",
        'ownerShopId', a."ownerShopId",
        'isOwnShop', a."ownerShopId" = p_shop_id,
        'bankName', a."bankName", 'accountNumber', a."accountNumber")
        order by (a."ownerShopId" = p_shop_id) desc, a.name)
      from public.finance_accounts a
      where not a."isArchived"
        and coalesce(a."accountClass", case when a.type = 'shopCash' then 'cash' else 'online' end) = 'online'
        and (a."ownerShopId" = p_shop_id
             or (a."shareScope" = 'sharedLinked'
                 and private.are_shops_directly_linked(p_shop_id, a."ownerShopId")))),
      '[]'::jsonb));
end $$;
revoke all on function public.get_account_reconciliation_accounts(uuid) from public, anon;
grant execute on function public.get_account_reconciliation_accounts(uuid) to authenticated;

-- Expected-cash breakdown for one business day from the finance ledger.
-- Excludes this reconciliation's own adjustment legs so re-preview /
-- edit shows the pre-adjustment expected closing.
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
      'category', t.category, 'description', t.description,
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

create or replace function public.get_cash_reconciliation_preview(
  p_shop_id uuid, p_business_date date, p_account_id text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_acc public.finance_accounts%rowtype;
  v_existing public.cash_reconciliations%rowtype;
  v_break jsonb;
begin
  v_acc := private.recon_cash_account(p_shop_id, p_account_id);
  select * into v_existing from public.cash_reconciliations
   where "shopId" = p_shop_id and "businessDate" = p_business_date
     and "accountId" = v_acc.id and status in ('submitted','approved')
   limit 1;
  v_break := private.cash_recon_breakdown(
    p_shop_id, p_business_date, v_acc.id,
    case when v_existing.id is null then null else v_existing.id end);
  return jsonb_build_object(
    'account', jsonb_build_object('id', v_acc.id, 'name', v_acc.name,
      'type', v_acc.type, 'balance', v_acc.balance),
    'businessDate', p_business_date,
    'breakdown', v_break,
    'existing', case when v_existing.id is null then null else to_jsonb(v_existing) end);
end $$;
revoke all on function public.get_cash_reconciliation_preview(uuid, date, text) from public, anon;
grant execute on function public.get_cash_reconciliation_preview(uuid, date, text) to authenticated;

-- Reverse a reconciliation's adjustment + shortage expense (internal).
create or replace function private.cash_recon_reverse_adjustment(
  p_row public.cash_reconciliations, p_actor_name text, p_actor_role text,
  p_actor_id uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_diff numeric := p_row.difference; v_tx_id text;
begin
  if v_diff <> 0 then
    v_tx_id := p_row.id || ':adj-rev:' || p_row.revision::text || ':' ||
               extract(epoch from clock_timestamp())::bigint::text;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, notes, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
    values (
      v_tx_id, p_row."shopId", p_row."shopId", p_row."accountId", 'adjustment',
      case when v_diff > 0 then 'out' else 'in' end, abs(v_diff),
      case when v_diff > 0 then 'Cash Excess' else 'Cash Shortage' end,
      'Cash reconciliation reversal ' || p_row."businessDate"::text ||
        case when v_diff > 0 then ' (excess removed)' else ' (shortage removed)' end,
      nullif(btrim(coalesce(p_reason,'')), ''),
      p_row.id, 'cashReconciliation',
      p_actor_name, p_actor_role, p_actor_id::text, now(), now(), now());
  end if;
  if p_row."expenseId" is not null then
    perform set_config('app.reconciliation_reversal', '1', true);
    delete from public.expenses
     where id = p_row."expenseId" and "shopId" = p_row."shopId";
    perform set_config('app.reconciliation_reversal', '', true);
  end if;
end $$;
revoke all on function private.cash_recon_reverse_adjustment(
  public.cash_reconciliations, text, text, uuid, text)
  from public, anon, authenticated;

create or replace function public.submit_cash_reconciliation(
  p_id text, p_shop_id uuid, p_business_date date, p_account_id text,
  p_counted_closing numeric, p_denominations jsonb default null,
  p_reason text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_acc public.finance_accounts%rowtype;
  v_existing public.cash_reconciliations%rowtype;
  v_break jsonb; v_expected numeric; v_diff numeric;
  v_actor record; v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_row public.cash_reconciliations%rowtype;
  v_tx_id text; v_expense_id text; v_occurred timestamptz;
begin
  select * into v_actor from private.recon_actor();
  if v_actor.actor_id is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  v_acc := private.recon_cash_account(p_shop_id, p_account_id);
  if p_business_date > v_today then
    raise exception 'Cash reconciliation date cannot be in the future.' using errcode = '22023';
  end if;
  if private.is_cashier() and p_business_date < v_today - 1 then
    raise exception 'Cashiers can reconcile today or yesterday only. Ask admin for older dates.'
      using errcode = '42501';
  end if;
  if p_counted_closing is null or p_counted_closing < 0
     or p_counted_closing <> round(p_counted_closing) then
    raise exception 'Counted cash must be a whole-rupee amount of 0 or more.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext(
    'cash-recon:' || p_shop_id::text || ':' || p_business_date::text || ':' || v_acc.id));
  select * into v_acc from public.finance_accounts where id = v_acc.id for update;

  select * into v_existing from public.cash_reconciliations
   where "shopId" = p_shop_id and "businessDate" = p_business_date
     and "accountId" = v_acc.id and status in ('submitted','approved')
   for update;
  if found then
    if v_existing.id = p_id and v_existing."countedClosing" = p_counted_closing then
      return jsonb_build_object('status','duplicate','reconciliation',to_jsonb(v_existing));
    end if;
    if v_existing.status = 'approved' then
      raise exception 'This day is already approved (counted Rs %). Admin must reverse it before it can be changed.',
        v_existing."countedClosing" using errcode = '22023';
    end if;
    -- Edit before approval: reverse old adjustment, then re-post below.
    perform private.cash_recon_reverse_adjustment(
      v_existing, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id,
      'edited before approval');
    v_row := v_existing;
  else
    v_row.id := p_id;
    v_row.revision := 0;
  end if;

  v_break := private.cash_recon_breakdown(
    p_shop_id, p_business_date, v_acc.id,
    case when v_existing.id is null then null else v_existing.id end);
  v_expected := (v_break->>'expectedClosing')::numeric;
  v_diff := p_counted_closing - v_expected;
  if v_diff <> 0 and coalesce(btrim(p_reason),'') = '' then
    raise exception 'There is a Rs % % difference. Write the reason, then submit with the difference.',
      abs(v_diff), case when v_diff < 0 then 'short' else 'excess' end
      using errcode = '22023';
  end if;

  v_row."shopId" := p_shop_id;
  v_row."businessDate" := p_business_date;
  v_row."accountId" := v_acc.id;
  v_row."accountName" := v_acc.name;
  v_row."openingBalance" := (v_break->>'openingBalance')::numeric;
  v_row."cashSales" := (v_break->>'cashSales')::numeric;
  v_row."splitCashSales" := (v_break->>'splitCashSales')::numeric;
  v_row."onlineSalesInfo" := (v_break->>'onlineSalesInfo')::numeric;
  v_row."creditCashReceived" := (v_break->>'creditCashReceived')::numeric;
  v_row."customerCashIn" := (v_break->>'customerCashIn')::numeric;
  v_row."customerCashOut" := (v_break->>'customerCashOut')::numeric;
  v_row."transfersIn" := (v_break->>'transfersIn')::numeric;
  v_row."transfersOut" := (v_break->>'transfersOut')::numeric;
  v_row."cashExpenses" := (v_break->>'cashExpenses')::numeric;
  v_row."cashBillPayments" := (v_break->>'cashBillPayments')::numeric;
  v_row."expenseReversals" := (v_break->>'expenseReversals')::numeric;
  v_row.payouts := (v_break->>'payouts')::numeric;
  v_row.returns := (v_break->>'returns')::numeric;
  v_row.adjustments := (v_break->>'adjustments')::numeric;
  v_row."otherIn" := (v_break->>'otherIn')::numeric;
  v_row."otherOut" := (v_break->>'otherOut')::numeric;
  v_row."expectedClosing" := v_expected;
  v_row."countedClosing" := p_counted_closing;
  v_row.difference := v_diff;
  v_row.denominations := p_denominations;
  v_row.reason := nullif(btrim(coalesce(p_reason,'')),'');
  v_row.note := nullif(btrim(coalesce(p_note,'')),'');
  v_row.breakdown := v_break;
  v_row.status := 'submitted';
  v_row.revision := coalesce(v_row.revision,0) + 1;
  v_row."submittedBy" := v_actor.actor_id::text;
  v_row."submittedByName" := v_actor.actor_name;
  v_row."submittedByRole" := v_actor.actor_role;
  v_row."submittedAt" := now();
  v_row."approvedBy" := null; v_row."approvedByName" := null; v_row."approvedAt" := null;
  v_row."reversedBy" := null; v_row."reversedByName" := null;
  v_row."reversedAt" := null; v_row."reverseReason" := null;
  v_row."updatedAt" := now();
  if v_existing.id is null then v_row."createdAt" := now(); end if;

  v_tx_id := null; v_expense_id := null;
  if v_diff <> 0 then
    v_occurred := case when p_business_date = v_today then now()
      else ((p_business_date::timestamp + interval '23 hours 59 minutes')
            at time zone 'Asia/Karachi') end;
    v_tx_id := v_row.id || ':adj:' || v_row.revision::text;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      category, description, notes, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt")
    values (
      v_tx_id, p_shop_id, p_shop_id, v_acc.id, 'adjustment',
      case when v_diff > 0 then 'in' else 'out' end, abs(v_diff),
      case when v_diff > 0 then 'Cash Excess' else 'Cash Shortage' end,
      case when v_diff > 0 then 'Cash Excess' else 'Cash Shortage' end ||
        ' — day-end reconciliation ' || p_business_date::text ||
        ' (expected Rs ' || v_expected::text || ', counted Rs ' ||
        p_counted_closing::text || ')',
      v_row.reason, v_row.id, 'cashReconciliation',
      v_actor.actor_name, v_actor.actor_role, v_actor.actor_id::text,
      v_occurred, now(), now())
    on conflict (id) do nothing;
    if v_diff < 0 then
      -- P&L operating expense, non-cash (adjustment already moved cash).
      v_expense_id := v_row.id || ':shortage-expense';
      insert into public.expenses (
        id, "shopId", category, description, amount, "expenseDate",
        "paidFromAccountId", "vendorId", "cashReconciliationId",
        "actorName", "actorRole", "createdBy", "createdAt", "updatedAt")
      values (
        v_expense_id, p_shop_id, 'Cash Shortage',
        'Cash Shortage — day-end reconciliation ' || p_business_date::text ||
          ' (expected Rs ' || v_expected::text || ', counted Rs ' ||
          p_counted_closing::text || ')' ||
          coalesce(' — ' || v_row.reason, ''),
        abs(v_diff),
        ((p_business_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi'),
        null, null, v_row.id,
        v_actor.actor_name, v_actor.actor_role, v_actor.actor_id::text, now(), now())
      on conflict (id) do update
        set amount = excluded.amount, description = excluded.description,
            "updatedAt" = now();
    end if;
  end if;
  v_row."adjustmentTxId" := v_tx_id;
  v_row."expenseId" := v_expense_id;

  if v_existing.id is null then
    insert into public.cash_reconciliations values (v_row.*);
  else
    update public.cash_reconciliations set
      "accountName" = v_row."accountName",
      "openingBalance" = v_row."openingBalance",
      "cashSales" = v_row."cashSales", "splitCashSales" = v_row."splitCashSales",
      "onlineSalesInfo" = v_row."onlineSalesInfo",
      "creditCashReceived" = v_row."creditCashReceived",
      "customerCashIn" = v_row."customerCashIn",
      "customerCashOut" = v_row."customerCashOut",
      "transfersIn" = v_row."transfersIn", "transfersOut" = v_row."transfersOut",
      "cashExpenses" = v_row."cashExpenses",
      "cashBillPayments" = v_row."cashBillPayments",
      "expenseReversals" = v_row."expenseReversals",
      payouts = v_row.payouts, returns = v_row.returns,
      adjustments = v_row.adjustments,
      "otherIn" = v_row."otherIn", "otherOut" = v_row."otherOut",
      "expectedClosing" = v_row."expectedClosing",
      "countedClosing" = v_row."countedClosing",
      difference = v_row.difference, denominations = v_row.denominations,
      reason = v_row.reason, note = v_row.note, breakdown = v_row.breakdown,
      status = 'submitted', revision = v_row.revision,
      "adjustmentTxId" = v_row."adjustmentTxId", "expenseId" = v_row."expenseId",
      "submittedBy" = v_row."submittedBy",
      "submittedByName" = v_row."submittedByName",
      "submittedByRole" = v_row."submittedByRole",
      "submittedAt" = v_row."submittedAt",
      "approvedBy" = null, "approvedByName" = null, "approvedAt" = null,
      "updatedAt" = now()
     where id = v_row.id
     returning * into v_row;
  end if;
  return jsonb_build_object('status','applied','reconciliation',to_jsonb(v_row));
end $$;
revoke all on function public.submit_cash_reconciliation(
  text, uuid, date, text, numeric, jsonb, text, text) from public, anon;
grant execute on function public.submit_cash_reconciliation(
  text, uuid, date, text, numeric, jsonb, text, text) to authenticated;

create or replace function public.approve_cash_reconciliation(
  p_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.cash_reconciliations%rowtype; v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can approve a cash reconciliation.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  update public.cash_reconciliations
     set status = 'approved', "approvedBy" = v_actor.actor_id::text,
         "approvedByName" = v_actor.actor_name, "approvedAt" = now(),
         "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id and status = 'submitted'
   returning * into v_row;
  if not found then
    select * into v_row from public.cash_reconciliations
     where id = p_id and "shopId" = p_shop_id;
    if not found then return jsonb_build_object('status','not_found'); end if;
    return jsonb_build_object('status','duplicate','reconciliation',to_jsonb(v_row));
  end if;
  return jsonb_build_object('status','applied','reconciliation',to_jsonb(v_row));
end $$;
revoke all on function public.approve_cash_reconciliation(text, uuid) from public, anon;
grant execute on function public.approve_cash_reconciliation(text, uuid) to authenticated;

create or replace function public.reverse_cash_reconciliation(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.cash_reconciliations%rowtype; v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can reverse a cash reconciliation.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  select * into v_row from public.cash_reconciliations
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','reconciliation',to_jsonb(v_row));
  end if;
  perform private.cash_recon_reverse_adjustment(
    v_row, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id, p_reason);
  update public.cash_reconciliations
     set status = 'reversed', "reversedBy" = v_actor.actor_id::text,
         "reversedByName" = v_actor.actor_name, "reversedAt" = now(),
         "reverseReason" = nullif(btrim(coalesce(p_reason,'')),''),
         "updatedAt" = now()
   where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','reconciliation',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_cash_reconciliation(text, uuid, text) from public, anon;
grant execute on function public.reverse_cash_reconciliation(text, uuid, text) to authenticated;

create or replace function public.delete_cash_reconciliation(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.cash_reconciliations%rowtype; v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can delete a cash reconciliation.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  select * into v_row from public.cash_reconciliations
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_row.status <> 'reversed' then
    perform private.cash_recon_reverse_adjustment(
      v_row, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id,
      coalesce(p_reason, 'deleted'));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy","clientBuild",reason)
  values ('cash_reconciliations', v_row.id, p_shop_id, to_jsonb(v_row),
          v_actor.actor_id, private.client_build(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''), 'cash reconciliation delete'));
  delete from public.cash_reconciliations where id = p_id and "shopId" = p_shop_id;
  return jsonb_build_object('status','applied','id',p_id);
end $$;
revoke all on function public.delete_cash_reconciliation(text, uuid, text) from public, anon;
grant execute on function public.delete_cash_reconciliation(text, uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Customer Cash Exchange
-- ---------------------------------------------------------------------
create or replace function private.exchange_post_legs(
  p_row public.customer_cash_exchanges, p_reverse boolean,
  p_actor_name text, p_actor_role text, p_actor_id uuid, p_reason text,
  p_leg_suffix text default '')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_cash_dir text; v_online_dir text; v_transfer text; v_suffix text;
  v_cash_acc public.finance_accounts%rowtype;
  v_online_acc public.finance_accounts%rowtype;
begin
  -- giveCash: cash out / online in. receiveCash: online out / cash in.
  v_cash_dir := case when p_row.direction = 'giveCashReceiveOnline' then 'out' else 'in' end;
  v_online_dir := case when p_row.direction = 'giveCashReceiveOnline' then 'in' else 'out' end;
  if p_reverse then
    v_cash_dir := case when v_cash_dir = 'out' then 'in' else 'out' end;
    v_online_dir := case when v_online_dir = 'out' then 'in' else 'out' end;
  end if;
  select * into v_cash_acc from public.finance_accounts
   where id = p_row."cashAccountId" for update;
  select * into v_online_acc from public.finance_accounts
   where id = p_row."onlineAccountId" for update;
  if v_cash_dir = 'out' and v_cash_acc.balance < p_row."cashAmount" then
    raise exception 'Not enough cash in %: balance Rs %, need Rs %.',
      v_cash_acc.name, v_cash_acc.balance, p_row."cashAmount" using errcode = '22023';
  end if;
  if v_online_dir = 'out' and v_online_acc.balance < p_row."onlineAmount" then
    raise exception 'Not enough balance in %: balance Rs %, need Rs %.',
      v_online_acc.name, v_online_acc.balance, p_row."onlineAmount" using errcode = '22023';
  end if;
  v_suffix := coalesce(p_leg_suffix, '') ||
    case when p_reverse then ':rev:' ||
      extract(epoch from clock_timestamp())::bigint::text else '' end;
  v_transfer := p_row.id || v_suffix;
  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", category, description, notes,
    "referenceId", "referenceType", "actorName", "actorRole", "createdBy",
    "occurredAt", "createdAt", "updatedAt")
  values (
    p_row.id || ':cash' || v_suffix, p_row."shopId",
    v_cash_acc."ownerShopId", p_row."cashAccountId", p_row."onlineAccountId",
    case when v_cash_dir = 'in' then 'transferIn' else 'transferOut' end,
    v_cash_dir, p_row."cashAmount", v_transfer,
    'Customer Cash Exchange',
    'Customer Cash Exchange' || case when p_reverse then ' reversal' else '' end ||
      case when p_row.direction = 'giveCashReceiveOnline'
        then ' — cash given to customer, online received in ' || coalesce(p_row."onlineAccountName",'online')
        else ' — cash received from customer, online sent from ' || coalesce(p_row."onlineAccountName",'online') end ||
      coalesce(' (' || nullif(btrim(coalesce(p_row."customerName",'')),'') || ')', ''),
    nullif(btrim(coalesce(p_reason, p_row.note, '')),''),
    p_row.id, 'customerCashExchange', p_actor_name, p_actor_role,
    p_actor_id::text, case when p_reverse then now() else p_row."occurredAt" end,
    now(), now());
  insert into public.finance_transactions (
    id, "shopId", "ownerShopId", "accountId", "counterpartyAccountId",
    type, direction, amount, "transferId", category, description, notes,
    "referenceId", "referenceType", "actorName", "actorRole", "createdBy",
    "occurredAt", "createdAt", "updatedAt")
  values (
    p_row.id || ':online' || v_suffix, p_row."shopId",
    v_online_acc."ownerShopId", p_row."onlineAccountId", p_row."cashAccountId",
    case when v_online_dir = 'in' then 'transferIn' else 'transferOut' end,
    v_online_dir, p_row."onlineAmount", v_transfer,
    'Customer Cash Exchange',
    'Customer Cash Exchange' || case when p_reverse then ' reversal' else '' end ||
      case when p_row.direction = 'giveCashReceiveOnline'
        then ' — online received from customer, cash given from ' || coalesce(p_row."cashAccountName",'cash')
        else ' — online sent to customer, cash received in ' || coalesce(p_row."cashAccountName",'cash') end ||
      coalesce(' (' || nullif(btrim(coalesce(p_row."customerName",'')),'') || ')', ''),
    nullif(btrim(coalesce(p_reason, p_row.note, '')),''),
    p_row.id, 'customerCashExchange', p_actor_name, p_actor_role,
    p_actor_id::text, case when p_reverse then now() else p_row."occurredAt" end,
    now(), now());
end $$;
revoke all on function private.exchange_post_legs(
  public.customer_cash_exchanges, boolean, text, text, uuid, text, text)
  from public, anon, authenticated;

create or replace function private.exchange_sync_fee_expense(
  p_row public.customer_cash_exchanges, p_actor_name text,
  p_actor_role text, p_actor_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_expense_id text;
begin
  perform set_config('app.reconciliation_reversal', '1', true);
  delete from public.expenses
   where "customerCashExchangeId" = p_row.id and "shopId" = p_row."shopId";
  perform set_config('app.reconciliation_reversal', '', true);
  if p_row."feeAmount" < 0 then
    v_expense_id := p_row.id || ':fee-expense';
    insert into public.expenses (
      id, "shopId", category, description, amount, "expenseDate",
      "paidFromAccountId", "vendorId", "customerCashExchangeId",
      "actorName", "actorRole", "createdBy", "createdAt", "updatedAt")
    values (
      v_expense_id, p_row."shopId", 'Cash Exchange Fee',
      'Cash Exchange Fee/Discount — customer cash exchange (cash Rs ' ||
        p_row."cashAmount"::text || ', online Rs ' || p_row."onlineAmount"::text || ')',
      abs(p_row."feeAmount"), p_row."occurredAt", null, null, p_row.id,
      p_actor_name, p_actor_role, p_actor_id::text, now(), now());
    return v_expense_id;
  end if;
  return null;
end $$;
revoke all on function private.exchange_sync_fee_expense(
  public.customer_cash_exchanges, text, text, uuid)
  from public, anon, authenticated;

create or replace function public.create_customer_cash_exchange(
  p_id text, p_shop_id uuid, p_direction text,
  p_cash_account_id text, p_online_account_id text,
  p_cash_amount numeric, p_online_amount numeric,
  p_customer_name text default null, p_customer_phone text default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_cash public.finance_accounts%rowtype;
  v_online public.finance_accounts%rowtype;
  v_existing public.customer_cash_exchanges%rowtype;
  v_row public.customer_cash_exchanges%rowtype;
  v_actor record;
begin
  select * into v_actor from private.recon_actor();
  if v_actor.actor_id is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  if p_direction not in ('giveCashReceiveOnline','receiveCashSendOnline') then
    raise exception 'Choose: customer needs cash, or customer gives cash.' using errcode = '22023';
  end if;
  if p_cash_amount is null or p_online_amount is null
     or p_cash_amount <= 0 or p_online_amount <= 0
     or p_cash_amount <> round(p_cash_amount)
     or p_online_amount <> round(p_online_amount) then
    raise exception 'Cash and online amounts must be whole rupees above 0.' using errcode = '22023';
  end if;
  v_cash := private.recon_cash_account(p_shop_id, p_cash_account_id);
  v_online := private.recon_online_account(p_shop_id, p_online_account_id);
  select * into v_existing from public.customer_cash_exchanges where id = p_id;
  if found then
    return jsonb_build_object('status','duplicate','exchange',to_jsonb(v_existing));
  end if;
  v_row.id := p_id;
  v_row."shopId" := p_shop_id;
  v_row.direction := p_direction;
  v_row."cashAccountId" := v_cash.id; v_row."cashAccountName" := v_cash.name;
  v_row."onlineAccountId" := v_online.id; v_row."onlineAccountName" := v_online.name;
  v_row."cashAmount" := p_cash_amount;
  v_row."onlineAmount" := p_online_amount;
  v_row."feeAmount" := case when p_direction = 'giveCashReceiveOnline'
    then p_online_amount - p_cash_amount
    else p_cash_amount - p_online_amount end;
  v_row."customerName" := nullif(btrim(coalesce(p_customer_name,'')),'');
  v_row."customerPhone" := nullif(btrim(coalesce(p_customer_phone,'')),'');
  v_row.reference := nullif(btrim(coalesce(p_reference,'')),'');
  v_row.note := nullif(btrim(coalesce(p_note,'')),'');
  v_row.status := 'posted';
  v_row."cashTxId" := p_id || ':cash';
  v_row."onlineTxId" := p_id || ':online';
  v_row."actorName" := v_actor.actor_name;
  v_row."actorRole" := v_actor.actor_role;
  v_row."createdBy" := v_actor.actor_id::text;
  v_row."occurredAt" := now();
  v_row."createdAt" := now(); v_row."updatedAt" := now();
  perform private.exchange_post_legs(
    v_row, false, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id, null);
  v_row."expenseId" := private.exchange_sync_fee_expense(
    v_row, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id);
  insert into public.customer_cash_exchanges values (v_row.*);
  return jsonb_build_object('status','applied','exchange',to_jsonb(v_row));
end $$;
revoke all on function public.create_customer_cash_exchange(
  text, uuid, text, text, text, numeric, numeric, text, text, text, text)
  from public, anon;
grant execute on function public.create_customer_cash_exchange(
  text, uuid, text, text, text, numeric, numeric, text, text, text, text)
  to authenticated;

-- Admin edit: reverse old legs, post corrected legs, same exchange id.
create or replace function public.update_customer_cash_exchange(
  p_id text, p_shop_id uuid, p_direction text,
  p_cash_account_id text, p_online_account_id text,
  p_cash_amount numeric, p_online_amount numeric,
  p_customer_name text default null, p_customer_phone text default null,
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.customer_cash_exchanges%rowtype;
  v_cash public.finance_accounts%rowtype;
  v_online public.finance_accounts%rowtype;
  v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can edit a customer cash exchange.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  select * into v_row from public.customer_cash_exchanges
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_row.status = 'reversed' then
    raise exception 'This exchange is reversed. Create a new one instead.' using errcode = '22023';
  end if;
  if p_direction not in ('giveCashReceiveOnline','receiveCashSendOnline')
     or p_cash_amount <= 0 or p_online_amount <= 0
     or p_cash_amount <> round(p_cash_amount)
     or p_online_amount <> round(p_online_amount) then
    raise exception 'Direction and whole-rupee amounts above 0 are required.' using errcode = '22023';
  end if;
  v_cash := private.recon_cash_account(p_shop_id, p_cash_account_id);
  v_online := private.recon_online_account(p_shop_id, p_online_account_id);
  perform private.exchange_post_legs(
    v_row, true, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id, 'edit');
  v_row.direction := p_direction;
  v_row."cashAccountId" := v_cash.id; v_row."cashAccountName" := v_cash.name;
  v_row."onlineAccountId" := v_online.id; v_row."onlineAccountName" := v_online.name;
  v_row."cashAmount" := p_cash_amount;
  v_row."onlineAmount" := p_online_amount;
  v_row."feeAmount" := case when p_direction = 'giveCashReceiveOnline'
    then p_online_amount - p_cash_amount
    else p_cash_amount - p_online_amount end;
  v_row."customerName" := nullif(btrim(coalesce(p_customer_name,'')),'');
  v_row."customerPhone" := nullif(btrim(coalesce(p_customer_phone,'')),'');
  v_row.reference := nullif(btrim(coalesce(p_reference,'')),'');
  v_row.note := nullif(btrim(coalesce(p_note,'')),'');
  -- Corrected legs need fresh ids/transfer id (originals stay as history).
  v_row."cashTxId" := p_id || ':cash:edit:' ||
    extract(epoch from clock_timestamp())::bigint::text;
  v_row."onlineTxId" := replace(v_row."cashTxId", ':cash:', ':online:');
  perform private.exchange_post_legs(
    v_row, false, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id, 'edit',
    ':edit:' || extract(epoch from clock_timestamp())::bigint::text);
  v_row."expenseId" := private.exchange_sync_fee_expense(
    v_row, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id);
  update public.customer_cash_exchanges set
    direction = v_row.direction,
    "cashAccountId" = v_row."cashAccountId",
    "cashAccountName" = v_row."cashAccountName",
    "onlineAccountId" = v_row."onlineAccountId",
    "onlineAccountName" = v_row."onlineAccountName",
    "cashAmount" = v_row."cashAmount", "onlineAmount" = v_row."onlineAmount",
    "feeAmount" = v_row."feeAmount",
    "customerName" = v_row."customerName",
    "customerPhone" = v_row."customerPhone",
    reference = v_row.reference, note = v_row.note,
    "cashTxId" = v_row."cashTxId", "onlineTxId" = v_row."onlineTxId",
    "expenseId" = v_row."expenseId", "updatedAt" = now()
   where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','exchange',to_jsonb(v_row));
end $$;
revoke all on function public.update_customer_cash_exchange(
  text, uuid, text, text, text, numeric, numeric, text, text, text, text)
  from public, anon;
grant execute on function public.update_customer_cash_exchange(
  text, uuid, text, text, text, numeric, numeric, text, text, text, text)
  to authenticated;

create or replace function public.reverse_customer_cash_exchange(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.customer_cash_exchanges%rowtype; v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can reverse a customer cash exchange.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  select * into v_row from public.customer_cash_exchanges
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','exchange',to_jsonb(v_row));
  end if;
  perform private.exchange_post_legs(
    v_row, true, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id, p_reason);
  perform set_config('app.reconciliation_reversal', '1', true);
  delete from public.expenses
   where "customerCashExchangeId" = p_id and "shopId" = p_shop_id;
  perform set_config('app.reconciliation_reversal', '', true);
  update public.customer_cash_exchanges
     set status = 'reversed', "expenseId" = null,
         "reversedBy" = v_actor.actor_id::text,
         "reversedByName" = v_actor.actor_name, "reversedAt" = now(),
         "reverseReason" = nullif(btrim(coalesce(p_reason,'')),''),
         "updatedAt" = now()
   where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','exchange',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_customer_cash_exchange(text, uuid, text) from public, anon;
grant execute on function public.reverse_customer_cash_exchange(text, uuid, text) to authenticated;

create or replace function public.delete_customer_cash_exchange(
  p_id text, p_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.customer_cash_exchanges%rowtype; v_actor record;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only admin can delete a customer cash exchange.' using errcode = '42501';
  end if;
  select * into v_actor from private.recon_actor();
  select * into v_row from public.customer_cash_exchanges
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if v_row.status <> 'reversed' then
    perform private.exchange_post_legs(
      v_row, true, v_actor.actor_name, v_actor.actor_role, v_actor.actor_id,
      coalesce(p_reason, 'deleted'));
    perform set_config('app.reconciliation_reversal', '1', true);
    delete from public.expenses
     where "customerCashExchangeId" = p_id and "shopId" = p_shop_id;
    perform set_config('app.reconciliation_reversal', '', true);
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy","clientBuild",reason)
  values ('customer_cash_exchanges', v_row.id, p_shop_id, to_jsonb(v_row),
          v_actor.actor_id, private.client_build(),
          coalesce(nullif(btrim(coalesce(p_reason,'')),''), 'customer cash exchange delete'));
  delete from public.customer_cash_exchanges where id = p_id and "shopId" = p_shop_id;
  return jsonb_build_object('status','applied','id',p_id);
end $$;
revoke all on function public.delete_customer_cash_exchange(text, uuid, text) from public, anon;
grant execute on function public.delete_customer_cash_exchange(text, uuid, text) to authenticated;

commit;
