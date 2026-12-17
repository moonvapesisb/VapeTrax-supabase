-- Created by Muse (Sheru) — Muse SQL 28: Contra settlement (customer credit vs other-shop payable)
-- Status: Not run yet.
-- =====================================================================
-- Case (17 Dec 2026): Zain Bhai owes Hostelcity Rs 2,200 customer
-- credit; Barakahu owes Zain vendor payable. Settle with NO cash/bank
-- movement, no sale/expense/profit:
--   Hostelcity: Zain credit 2,200 -> 0,
--               Barakahu Receivable 122,735 -> 124,935
--   Barakahu:   Zain payable 44,810 -> 42,610,
--               Hostelcity Payable 122,735 -> 124,935
-- Existing routes do not fit: Cross-Shop Settlement (SQL 24) needs a
-- Cash/Online source and DECREASES inter-shop balances; credit
-- payment only accepts Cash/Online; Credit Waiver books an expense.
--
-- Waiver inconsistency handled atomically: a posted Credit Waiver for
-- the same customer+amount may already exist while the stored
-- customers.creditBalance still shows the amount owed (stale counter;
-- history derived balance already 0), or the stored balance may be 0
-- with the waiver fully posted. Either way the settlement ends with
-- exactly ONE clearing of the amount: customer balance reduced by the
-- settlement, a contraSettlement credits row, waiver rows/expense
-- removed and the waiver marked reversed, so no waiver expense
-- double-counts beside the inter-shop receivable increase. Reversal
-- restores the waiver state exactly (mode recorded on the row).
-- A consistent waiver inside a larger balance is left untouched.
--
-- One contra_settlements row + component rows existing reports read:
--   * credits row transactionType 'contraSettlement' (derived history
--     counts it as paid; Dashboard cash-received does not),
--   * vendorBill target: bill_payments + liability_charges (source =
--     inter-shop payable account; its finance leg IS the payable leg),
--   * openingEntry/fundAddition/coaAccount/person/financeAccount
--     target: liability_payments row paidFrom inter-shop payable.
-- Finance legs: inter receivable 'in' (asset rises), inter payable
-- 'out' (owed rises), plus target finance account 'in' when the
-- payable target is itself a finance account. No Cash/Online/Askari
-- leg anywhere. Component rows are guard-locked to these RPCs.
-- Admin of the credit shop only; cashier: no table, no RPC, no UI.
-- Expected-balance guards: caller passes the balances shown in the
-- confirmation; any mismatch aborts with the actual figure.
-- Create is idempotent by id. Additive and rerun-safe.
-- Apply after Muse SQL 27.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.balance_sheet_admin(uuid)') is null
     or to_regprocedure('private.liability_outstanding(uuid,text,text,text)') is null
     or to_regprocedure('private.create_liability_charge(text,uuid,text,text,text,text,text,text,numeric,timestamptz,text,text,text)') is null
     or to_regprocedure('private.reverse_liability_charge_for(uuid,text,text,text)') is null
     or to_regprocedure('private.credit_waiver_remove_rows(public.credit_waivers,text)') is null
     or to_regprocedure('private.credit_waiver_post_rows(public.credit_waivers,text,uuid)') is null
     or to_regprocedure('private.transfer_shop_name(uuid)') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.liability_payments') is null
     or to_regclass('public.liability_charges') is null
     or to_regclass('public.credit_waivers') is null
     or to_regclass('public.customers') is null
     or to_regclass('public.credits') is null
     or to_regclass('public.bills') is null
     or to_regclass('public.bill_payments') is null
     or to_regclass('public.shop_links') is null then
    raise exception 'apply Muse SQL 18-27 (waiver/balance sheet/settlement) first';
  end if;
end $$;

-- Ledger reference / credit transaction types for contra legs.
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
       'employeeAdvance','employeeAdvanceRecovery','contraSettlement'));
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
           or "transactionType" in ('given','taken','waiver','contraSettlement'));
end $$;

create table if not exists public.contra_settlements (
  id                      text primary key,
  "creditShopId"          uuid not null references auth.users(id),
  "payableShopId"         uuid not null references auth.users(id),
  "customerId"            text not null,
  "customerName"          text,
  "payableTargetType"     text not null check ("payableTargetType" in
                            ('vendorBill','openingEntry','financeAccount',
                             'fundAddition','coaAccount','person')),
  "payableTargetId"       text not null,
  "payableLabel"          text,
  "interReceivableAccountId" text not null references public.finance_accounts(id),
  "interReceivableName"   text,
  "interPayableAccountId" text not null references public.finance_accounts(id),
  "interPayableName"      text,
  amount                  numeric not null check (amount > 0 and amount = trunc(amount)),
  "settlementDate"        timestamptz not null default now(),
  reference               text,
  note                    text,
  status                  text not null default 'posted' check (status in ('posted','reversed')),
  revision                integer not null default 1,
  "creditEntryId"         text not null unique,
  "billPaymentId"         text unique,
  "liabilityPaymentId"    text unique,
  "waiverId"              text,
  "waiverMode"            text check ("waiverMode" is null or "waiverMode" in
                            ('neutralisedStaleBalance','reversedConsistent')),
  "customerBalanceBefore" numeric,
  "customerBalanceAfter"  numeric,
  "payableOutstandingBefore" numeric,
  "payableOutstandingAfter"  numeric,
  "interOutstandingBefore" numeric,
  "interOutstandingAfter"  numeric,
  "actorName"             text,
  "createdBy"             text,
  "reversedBy"            text,
  "reversedByName"        text,
  "reversedAt"            timestamptz,
  "reverseReason"         text,
  "createdAt"             timestamptz not null default now(),
  "updatedAt"             timestamptz not null default now(),
  check ("creditShopId" <> "payableShopId")
);
create index if not exists contra_settlements_credit_idx
  on public.contra_settlements ("creditShopId", status, "settlementDate" desc);
create index if not exists contra_settlements_payable_idx
  on public.contra_settlements ("payableShopId", status, "settlementDate" desc);

alter table public.contra_settlements enable row level security;
drop policy if exists contra_settlements_select on public.contra_settlements;
create policy contra_settlements_select on public.contra_settlements
  for select using (
    not private.is_cashier()
    and (private.legacy_is_shop_admin("creditShopId")
         or private.legacy_is_shop_admin("payableShopId"))
  );
revoke all on table public.contra_settlements from public, anon;
grant select on table public.contra_settlements to authenticated;

-- Component rows must not be edited/deleted on their own; the contra
-- RPCs set a transaction-local flag around their own writes.
create or replace function private.contra_settlement_component_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.contra_settlement', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'credits'
     and coalesce(to_jsonb(old)->>'transactionType', '') = 'contraSettlement' then
    raise exception 'This credit entry is part of a contra settlement. Edit, reverse or delete the settlement in Manage Cash > Contra Settlement so both shops move together.'
      using errcode = '22023';
  end if;
  if tg_table_name = 'bill_payments' and exists (
    select 1 from public.contra_settlements s where s."billPaymentId" = old.id
  ) then
    raise exception 'This bill payment is part of a contra settlement. Edit, reverse or delete the settlement in Manage Cash > Contra Settlement so both shops move together.'
      using errcode = '22023';
  end if;
  if tg_table_name = 'liability_payments' and exists (
    select 1 from public.contra_settlements s where s."liabilityPaymentId" = old.id
  ) then
    raise exception 'This liability payment is part of a contra settlement. Edit, reverse or delete the settlement in Manage Cash > Contra Settlement so both shops move together.'
      using errcode = '22023';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function private.contra_settlement_component_guard()
  from public, anon, authenticated;
drop trigger if exists credits_contra_guard on public.credits;
create trigger credits_contra_guard
  before update or delete on public.credits
  for each row execute function private.contra_settlement_component_guard();
drop trigger if exists bill_payments_contra_guard on public.bill_payments;
create trigger bill_payments_contra_guard
  before update or delete on public.bill_payments
  for each row execute function private.contra_settlement_component_guard();
drop trigger if exists liability_payments_contra_guard on public.liability_payments;
create trigger liability_payments_contra_guard
  before update or delete on public.liability_payments
  for each row execute function private.contra_settlement_component_guard();

-- Direct inserts of contra credit rows are refused (RPC only), same
-- pattern as the waiver guard.
create or replace function private.guard_contra_credit_row()
returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(new."transactionType", '') = 'contraSettlement'
     and coalesce(current_setting('app.contra_settlement', true), '') <> 'on'
     and current_user in ('authenticated', 'anon', 'service_role') then
    raise exception 'Contra settlement entries can only be created by the shop admin from Manage Cash > Contra Settlement.'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function private.guard_contra_credit_row()
  from public, anon, authenticated;
drop trigger if exists credits_contra_insert_guard on public.credits;
create trigger credits_contra_insert_guard
  before insert on public.credits
  for each row execute function private.guard_contra_credit_row();

-- Derived customer balance from ledger rows (history view formula):
-- credit sales + given - taken - waiver - contraSettlement.
create or replace function private.contra_customer_derived(
  p_shop uuid, p_customer_id text)
returns numeric language sql stable security definer set search_path = '' as $$
  select round((
    coalesce((select sum(case when s."paymentMethod" = 'credit'
                               then coalesce(s."totalAmount", 0)
                              when s."paymentMethod" = 'split'
                               then coalesce((s."splitAmounts"->>'credit')::numeric, 0)
                              else 0 end)
                from public.sales s
               where s."shopId" = p_shop and s."customerId" = p_customer_id), 0)
    + coalesce((select sum(case when c."transactionType" = 'given' then c.amount
                                else -c.amount end)
                  from public.credits c
                 where c."shopId" = p_shop and c."customerId" = p_customer_id
                   and c."creditType" = 'customer'), 0)
  ) * 100) / 100
$$;
revoke all on function private.contra_customer_derived(uuid, text)
  from public, anon, authenticated;

-- Validate a proposed contra settlement and resolve every balance.
-- Expected guards (nullable): when supplied, abort on any mismatch
-- naming the actual figure, so a stale confirmation never posts.
create or replace function private.contra_settlement_validate(
  p_credit_shop uuid, p_payable_shop uuid, p_customer_id text,
  p_target_type text, p_target_id text, p_amount numeric,
  p_date timestamptz,
  p_expected_customer_balance numeric default null,
  p_expected_payable_outstanding numeric default null,
  p_expected_inter_outstanding numeric default null)
returns table(
  customer_name text, customer_balance numeric, customer_derived numeric,
  waiver_id text, waiver_mode text,
  payable_label text, payable_outstanding numeric,
  inter_receivable_id text, inter_receivable_name text,
  inter_payable_id text, inter_payable_name text,
  inter_outstanding numeric)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_customer public.customers%rowtype;
  v_receivable public.finance_accounts%rowtype;
  v_payable_acc public.finance_accounts%rowtype;
  v_waiver public.credit_waivers%rowtype;
  v_bill public.bills%rowtype;
begin
  perform private.balance_sheet_admin(p_credit_shop);
  if p_payable_shop is null or p_payable_shop = p_credit_shop then
    raise exception 'Choose the other linked shop that owes the payable.'
      using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.shop_links l
     where (l."shopA" = p_credit_shop and l."shopB" = p_payable_shop)
        or (l."shopA" = p_payable_shop and l."shopB" = p_credit_shop)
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
  if p_target_type not in ('vendorBill','openingEntry','financeAccount',
                           'fundAddition','coaAccount','person') then
    raise exception 'Payable must be a vendor bill, person/term-loan liability, Add Funds loan, COA liability or liability account in the other shop.'
      using errcode = '22023';
  end if;

  select * into v_customer from public.customers
   where id = p_customer_id and "shopId" = p_credit_shop;
  if not found then
    raise exception 'Customer not found in this shop.' using errcode = '22023';
  end if;
  customer_name := v_customer.name;
  customer_balance := round(coalesce(v_customer."creditBalance", 0) * 100) / 100;
  customer_derived := private.contra_customer_derived(p_credit_shop, p_customer_id);
  if p_expected_customer_balance is not null
     and customer_balance <> round(p_expected_customer_balance * 100) / 100 then
    raise exception 'Customer balance changed: confirmation showed Rs %, actual stored balance is Rs %. Refresh and confirm again.',
      p_expected_customer_balance, customer_balance using errcode = '22023';
  end if;

  -- Matching posted waiver for exactly this amount, if any.
  select * into v_waiver from public.credit_waivers
   where "shopId" = p_credit_shop and "customerId" = p_customer_id
     and status = 'posted' and amount = p_amount
   order by "occurredAt" desc limit 1;
  waiver_id := null; waiver_mode := null;
  if v_waiver.id is not null then
    if customer_balance = 0 and customer_derived = 0 then
      -- Waiver fully posted; balance already cleared by it. The
      -- settlement reverses the waiver first, then clears by contra.
      waiver_id := v_waiver.id; waiver_mode := 'reversedConsistent';
    elsif customer_derived = round((customer_balance - p_amount) * 100) / 100
          and customer_balance >= p_amount then
      -- Stored balance still includes the waived amount (history
      -- already shows it waived). Neutralise waiver rows/expense
      -- without touching the stored balance, then clear by contra.
      waiver_id := v_waiver.id; waiver_mode := 'neutralisedStaleBalance';
    end if;
    -- Otherwise the waiver is a consistent part of a larger balance;
    -- leave it untouched.
  end if;
  if waiver_mode is null and p_amount > customer_balance then
    raise exception 'Settlement Rs % is more than %''s credit balance Rs %.',
      p_amount, v_customer.name, customer_balance using errcode = '22023';
  end if;

  select * into v_receivable from public.finance_accounts
   where "ownerShopId" = p_credit_shop and "counterpartyShopId" = p_payable_shop
     and "accountClass" = 'otherCurrentAsset' and not "isArchived";
  if not found then
    raise exception 'No inter-shop receivable account to the other shop in this shop. Record the inter-shop balance first.'
      using errcode = '22023';
  end if;
  select * into v_payable_acc from public.finance_accounts
   where "ownerShopId" = p_payable_shop and "counterpartyShopId" = p_credit_shop
     and "accountClass" = 'currentLiability' and not "isArchived";
  if not found then
    raise exception 'No inter-shop payable account in the other shop. Record the inter-shop balance there first.'
      using errcode = '22023';
  end if;
  inter_receivable_id := v_receivable.id;
  inter_receivable_name := v_receivable.name;
  inter_payable_id := v_payable_acc.id;
  inter_payable_name := v_payable_acc.name;
  inter_outstanding := round(v_receivable.balance * 100) / 100;
  if round((-v_payable_acc.balance) * 100) / 100 <> inter_outstanding then
    raise exception 'Inter-shop balances do not match: % receivable Rs % vs % payable Rs % in the other shop. Reconcile them first.',
      v_receivable.name, inter_outstanding, v_payable_acc.name,
      round((-v_payable_acc.balance) * 100) / 100 using errcode = '22023';
  end if;
  if p_expected_inter_outstanding is not null
     and inter_outstanding <> round(p_expected_inter_outstanding * 100) / 100 then
    raise exception 'Inter-shop balance changed: confirmation showed Rs %, actual is Rs %. Refresh and confirm again.',
      p_expected_inter_outstanding, inter_outstanding using errcode = '22023';
  end if;

  if p_target_type = 'vendorBill' then
    select * into v_bill from public.bills
     where id = p_target_id and "shopId" = p_payable_shop;
    if not found then
      raise exception 'Vendor bill not found in the other shop.' using errcode = '22023';
    end if;
    if v_bill.status = 'void' then
      raise exception 'That vendor bill is void.' using errcode = '22023';
    end if;
    payable_outstanding := round((v_bill.amount - v_bill."amountPaid") * 100) / 100;
    payable_label := coalesce(
      (select name from public.vendors where id = v_bill."vendorId"), 'Vendor')
      || ' — ' || coalesce(nullif(btrim(v_bill.description), ''), v_bill.category);
  else
    payable_outstanding := private.liability_outstanding(
      p_payable_shop, p_target_type, p_target_id, null);
    if payable_outstanding is null then
      raise exception 'Payable not found in the other shop, or it is not a payable liability.'
        using errcode = '22023';
    end if;
    payable_label := case p_target_type
      when 'openingEntry' then (select concat_ws(' — ', "accountName", "counterpartyName")
        from public.balance_sheet_opening_entries
       where id = p_target_id and "shopId" = p_payable_shop)
      when 'financeAccount' then (select name from public.finance_accounts
       where id = p_target_id and "ownerShopId" = p_payable_shop)
      when 'fundAddition' then (select concat_ws(' — ', "sourceType", "sourceName")
        from public.fund_additions
       where id = p_target_id and "shopId" = p_payable_shop)
      when 'coaAccount' then (select code || ' ' || name
        from public.chart_of_accounts
       where id = p_target_id and "shopId" = p_payable_shop)
      else p_target_id end;
    if p_target_type = 'financeAccount'
       and p_target_id in (inter_payable_id, inter_receivable_id) then
      raise exception 'The payable cannot be the inter-shop account itself.'
        using errcode = '22023';
    end if;
  end if;
  if p_expected_payable_outstanding is not null
     and payable_outstanding <> round(p_expected_payable_outstanding * 100) / 100 then
    raise exception 'Payable balance changed: confirmation showed Rs %, actual outstanding is Rs %. Refresh and confirm again.',
      p_expected_payable_outstanding, payable_outstanding using errcode = '22023';
  end if;
  if p_amount > payable_outstanding then
    raise exception 'Settlement Rs % is more than payable % outstanding Rs %.',
      p_amount, payable_label, payable_outstanding using errcode = '22023';
  end if;
  return next;
end $$;
revoke all on function private.contra_settlement_validate(uuid,uuid,text,text,text,numeric,timestamptz,numeric,numeric,numeric)
  from public, anon, authenticated;

-- Post (sign +1) or undo (sign -1) every component of a settlement.
-- Finance ledger is append-only: undo writes mirror legs. Component
-- rows (credits / bill payment / liability payment / waiver) are
-- inserted or removed under the guard flag, with snapshots.
create or replace function private.contra_settlement_apply(
  p_row public.contra_settlements, p_sign integer, p_suffix text,
  p_reason text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_desc text := 'Contra settlement — ' ||
    coalesce(p_row."customerName", 'customer') || ' credit settled against ' ||
    coalesce(p_row."payableLabel", 'payable') || ' (' ||
    private.transfer_shop_name(p_row."payableShopId") || ' payable, ' ||
    private.transfer_shop_name(p_row."creditShopId") || ' credit)';
  v_notes text := concat_ws(' · ', nullif(p_row.reference, ''),
    nullif(p_row.note, ''),
    'No cash/online/Askari movement; no sale/expense/profit');
  v_actor text := coalesce(p_row."actorName", 'Admin');
  v_waiver public.credit_waivers%rowtype;
  v_bill public.bills%rowtype;
  v_charge public.liability_charges%rowtype;
  v_new_paid numeric;
begin
  perform set_config('app.contra_settlement', 'on', true);

  if p_sign > 0 then
    -- Waiver neutralisation/reversal first, so exactly one clearing
    -- (the contra row below) remains and no waiver expense stands.
    if p_row."waiverId" is not null then
      select * into v_waiver from public.credit_waivers
       where id = p_row."waiverId" for update;
      if found and v_waiver.status = 'posted' then
        insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
        values ('credit_waivers', v_waiver.id, p_row."creditShopId",
                to_jsonb(v_waiver), auth.uid(),
                'waiver replaced by contra settlement ' || p_row.id);
        perform private.credit_waiver_remove_rows(v_waiver,
          'waiver replaced by contra settlement ' || p_row.id);
        update public.credit_waivers set
          status = 'reversed', "reversedBy" = auth.uid()::text,
          "reversedByName" = v_actor, "reversedAt" = now(),
          "reverseReason" = 'Replaced by contra settlement: credit settled against '
            || coalesce(p_row."payableLabel", 'other-shop payable')
            || ' in ' || private.transfer_shop_name(p_row."payableShopId"),
          "updatedAt" = now()
        where id = v_waiver.id;
        if p_row."waiverMode" = 'reversedConsistent' then
          -- Stored balance had already been cleared by the waiver;
          -- restore it so the contra row is the single clearing.
          update public.customers
             set "creditBalance" = round((coalesce("creditBalance",0) + p_row.amount) * 100) / 100,
                 "updatedAt" = now()
           where id = p_row."customerId" and "shopId" = p_row."creditShopId";
        end if;
      end if;
    end if;

    insert into public.credits (
      id, "shopId", "creditType", "customerId", "transactionType", amount,
      description, "paymentMethod", "accountId",
      "actorName", "actorRole", "createdBy", "createdAt", "createdAtClient")
    values (
      p_row."creditEntryId", p_row."creditShopId", 'customer',
      p_row."customerId", 'contraSettlement', p_row.amount,
      v_desc || ' (non-cash, no cash/account effect)',
      null, null,
      v_actor, 'admin', auth.uid()::text,
      p_row."settlementDate", p_row."settlementDate")
    on conflict (id) do nothing;
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance",0) - p_row.amount) * 100) / 100,
           "updatedAt" = now()
     where id = p_row."customerId" and "shopId" = p_row."creditShopId";

    if p_row."payableTargetType" = 'vendorBill' then
      select * into v_bill from public.bills
       where id = p_row."payableTargetId" and "shopId" = p_row."payableShopId"
       for update;
      -- Liability charge row written directly (create_liability_charge
      -- would demand payable-shop admin; the caller is credit-shop
      -- admin). The inter-payable finance leg is posted below.
      insert into public.liability_charges (
        id,"shopId","sourceType","sourceId","sourceLabel","relatedType",
        "relatedId","relatedLabel",amount,"chargeDate",reference,note,
        "cashFlowCategory",status,revision,"actorName","createdBy")
      values (
        'liabcharge:' || p_row."billPaymentId", p_row."payableShopId",
        'financeAccount', p_row."interPayableAccountId",
        coalesce(p_row."interPayableName", 'Inter-shop payable'),
        'billPayment', p_row."billPaymentId",
        'Bill ' || coalesce(p_row."payableLabel", 'vendor'),
        p_row.amount, p_row."settlementDate", p_row.reference,
        concat_ws(' · ', p_row.note, v_desc), 'operating', 'posted',
        p_row.revision, v_actor, auth.uid()::text)
      on conflict ("shopId", "relatedType", "relatedId") do update set
        amount = excluded.amount, status = 'posted',
        revision = excluded.revision, "chargeDate" = excluded."chargeDate",
        reference = excluded.reference, note = excluded.note,
        "reversedAt" = null, "reverseReason" = null, "updatedAt" = now()
      returning * into v_charge;
      insert into public.bill_payments (
        id,"shopId","billId","vendorId",amount,"paidFromAccountId",
        "financeTransactionId","paymentDate","actorName","actorRole",
        "createdBy","liabilityChargeId","liabilitySourceLabel")
      values (p_row."billPaymentId", p_row."payableShopId", v_bill.id,
              v_bill."vendorId", p_row.amount, p_row."interPayableAccountId",
              null, p_row."settlementDate", v_actor, 'admin',
              auth.uid()::text, v_charge.id, v_charge."sourceLabel")
      on conflict (id) do nothing;
      v_new_paid := v_bill."amountPaid" + p_row.amount;
      update public.bills set "amountPaid" = v_new_paid,
        status = case when v_new_paid >= amount then 'paid' else 'partly_paid' end,
        "updatedAt" = now()
       where id = v_bill.id;
    else
      insert into public.liability_payments (
        id,"shopId","targetType","targetId","targetLabel","paidFromAccountId",
        "paidFromAccountName",amount,"paymentDate",reference,note,status,
        revision,"outstandingBefore","outstandingAfter","actorName","createdBy",
        "updatedAt")
      values (
        p_row."liabilityPaymentId", p_row."payableShopId",
        p_row."payableTargetType", p_row."payableTargetId",
        coalesce(p_row."payableLabel", 'Payable') || ' — contra settlement',
        p_row."interPayableAccountId",
        coalesce(p_row."interPayableName", 'Inter-shop payable') ||
          ' (contra settlement — no cash/online paid from this shop)',
        p_row.amount, p_row."settlementDate", p_row.reference,
        concat_ws(' · ', p_row.note, v_desc),
        'posted', p_row.revision,
        p_row."payableOutstandingBefore", p_row."payableOutstandingAfter",
        v_actor, auth.uid()::text, now())
      on conflict (id) do update set
        amount = excluded.amount, status = 'posted',
        revision = excluded.revision,
        "outstandingBefore" = excluded."outstandingBefore",
        "outstandingAfter" = excluded."outstandingAfter",
        "paymentDate" = excluded."paymentDate",
        reference = excluded.reference, note = excluded.note,
        "reversedBy" = null, "reversedByName" = null,
        "reversedAt" = null, "reverseReason" = null, "updatedAt" = now();
    end if;
  else
    -- Undo: payable component first, then credit, then waiver restore.
    if p_row."payableTargetType" = 'vendorBill' then
      select * into v_bill from public.bills
       where id = p_row."payableTargetId" and "shopId" = p_row."payableShopId"
       for update;
      if found and exists (select 1 from public.bill_payments
                            where id = p_row."billPaymentId") then
        insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
        select 'bill_payments', bp.id, p_row."payableShopId", to_jsonb(bp),
               auth.uid(), coalesce(p_reason, 'contra settlement reversed')
          from public.bill_payments bp where bp.id = p_row."billPaymentId";
        delete from public.bill_payments where id = p_row."billPaymentId";
        v_new_paid := greatest(0, v_bill."amountPaid" - p_row.amount);
        update public.bills set "amountPaid" = v_new_paid,
          status = case when v_new_paid >= amount then 'paid'
                        when v_new_paid > 0 then 'partly_paid'
                        else 'unpaid' end,
          "updatedAt" = now()
         where id = v_bill.id;
      end if;
      insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
      select 'liability_charges', lc.id, p_row."payableShopId", to_jsonb(lc),
             auth.uid(), coalesce(p_reason, 'contra settlement reversed')
        from public.liability_charges lc
       where lc."shopId" = p_row."payableShopId"
         and lc."relatedType" = 'billPayment'
         and lc."relatedId" = p_row."billPaymentId" and lc.status = 'posted';
      update public.liability_charges set
        status = 'reversed', "reversedAt" = now(),
        "reverseReason" = coalesce(p_reason, 'contra settlement reversed'),
        "updatedAt" = now()
       where "shopId" = p_row."payableShopId"
         and "relatedType" = 'billPayment'
         and "relatedId" = p_row."billPaymentId" and status = 'posted';
    else
      update public.liability_payments set
        status = 'reversed', "reversedBy" = auth.uid()::text,
        "reversedByName" = v_actor, "reversedAt" = now(),
        "reverseReason" = coalesce(p_reason, 'contra settlement reversed'),
        "updatedAt" = now()
       where id = p_row."liabilityPaymentId" and status = 'posted';
    end if;

    if exists (select 1 from public.credits where id = p_row."creditEntryId") then
      insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
      select 'credits', c.id, p_row."creditShopId", to_jsonb(c), auth.uid(),
             coalesce(p_reason, 'contra settlement reversed')
        from public.credits c where c.id = p_row."creditEntryId";
      delete from public.credits where id = p_row."creditEntryId";
      update public.customers
         set "creditBalance" = round((coalesce("creditBalance",0) + p_row.amount) * 100) / 100,
             "updatedAt" = now()
       where id = p_row."customerId" and "shopId" = p_row."creditShopId";
    end if;

    if p_row."waiverId" is not null then
      select * into v_waiver from public.credit_waivers
       where id = p_row."waiverId" for update;
      if found and v_waiver.status = 'reversed' then
        perform private.credit_waiver_post_rows(
          v_waiver, coalesce(v_waiver."actorName", v_actor),
          coalesce(nullif(v_waiver."createdBy", '')::uuid, auth.uid()));
        update public.credit_waivers set
          status = 'posted', "reversedBy" = null, "reversedByName" = null,
          "reversedAt" = null, "reverseReason" = null, "updatedAt" = now()
        where id = v_waiver.id;
        if p_row."waiverMode" = 'reversedConsistent' then
          update public.customers
             set "creditBalance" = round((coalesce("creditBalance",0) - p_row.amount) * 100) / 100,
                 "updatedAt" = now()
           where id = p_row."customerId" and "shopId" = p_row."creditShopId";
        end if;
      end if;
    end if;
  end if;

  -- Finance legs (append-only; undo mirrors): receivable in, payable
  -- out, plus target account in when the payable is a finance account.
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'contra:' || p_row.id || ':receivable:' || p_suffix,
    p_row."creditShopId", p_row."creditShopId",
    p_row."interReceivableAccountId", null, 'adjustment',
    case when p_sign > 0 then 'in' else 'out' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'contraSettlement',
    v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
  on conflict (id) do nothing;
  insert into public.finance_transactions (
    id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
    amount,description,notes,"referenceId","referenceType","actorName",
    "actorRole","createdBy","occurredAt","createdAt","updatedAt")
  values (
    'contra:' || p_row.id || ':payable:' || p_suffix,
    p_row."payableShopId", p_row."payableShopId",
    p_row."interPayableAccountId", null, 'adjustment',
    case when p_sign > 0 then 'out' else 'in' end,
    p_row.amount, v_desc, v_notes, p_row.id, 'contraSettlement',
    v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
  on conflict (id) do nothing;
  if p_row."payableTargetType" = 'financeAccount' then
    insert into public.finance_transactions (
      id,"shopId","ownerShopId","accountId","counterpartyAccountId",type,direction,
      amount,description,notes,"referenceId","referenceType","actorName",
      "actorRole","createdBy","occurredAt","createdAt","updatedAt")
    values (
      'contra:' || p_row.id || ':target:' || p_suffix,
      p_row."payableShopId", p_row."payableShopId",
      p_row."payableTargetId", p_row."interPayableAccountId", 'adjustment',
      case when p_sign > 0 then 'in' else 'out' end,
      p_row.amount, v_desc, v_notes, p_row.id, 'contraSettlement',
      v_actor, 'admin', auth.uid()::text, p_row."settlementDate", now(), now())
    on conflict (id) do nothing;
  end if;

  perform set_config('app.contra_settlement', '', true);
end $$;
revoke all on function private.contra_settlement_apply(public.contra_settlements,integer,text,text)
  from public, anon, authenticated;

create or replace function public.create_contra_settlement(
  p_id text, p_credit_shop_id uuid, p_payable_shop_id uuid,
  p_customer_id text, p_payable_target_type text, p_payable_target_id text,
  p_amount numeric, p_settlement_date timestamptz default now(),
  p_reference text default null, p_note text default null,
  p_expected_customer_balance numeric default null,
  p_expected_payable_outstanding numeric default null,
  p_expected_inter_outstanding numeric default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.contra_settlements%rowtype;
  v_check record;
  v_date timestamptz := coalesce(p_settlement_date, now());
begin
  perform private.balance_sheet_admin(p_credit_shop_id);
  if coalesce(btrim(p_id), '') = '' then
    raise exception 'Settlement id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.contra_settlements where id = p_id;
  if found then
    if v_row."creditShopId" = p_credit_shop_id
       and v_row."payableShopId" = p_payable_shop_id
       and v_row."customerId" = p_customer_id
       and v_row."payableTargetType" = p_payable_target_type
       and v_row."payableTargetId" = p_payable_target_id
       and v_row.amount = p_amount then
      return jsonb_build_object('status','duplicate','settlement',to_jsonb(v_row));
    end if;
    raise exception 'That settlement id already exists with different details.'
      using errcode = '22023';
  end if;
  select * into v_check from private.contra_settlement_validate(
    p_credit_shop_id, p_payable_shop_id, p_customer_id,
    p_payable_target_type, p_payable_target_id, p_amount, v_date,
    p_expected_customer_balance, p_expected_payable_outstanding,
    p_expected_inter_outstanding);
  perform 1 from public.customers
   where id = p_customer_id and "shopId" = p_credit_shop_id for update;
  perform 1 from public.finance_accounts
   where id in (v_check.inter_receivable_id, v_check.inter_payable_id)
   order by id for update;
  insert into public.contra_settlements (
    id,"creditShopId","payableShopId","customerId","customerName",
    "payableTargetType","payableTargetId","payableLabel",
    "interReceivableAccountId","interReceivableName",
    "interPayableAccountId","interPayableName",
    amount,"settlementDate",reference,note,status,revision,
    "creditEntryId","billPaymentId","liabilityPaymentId",
    "waiverId","waiverMode",
    "customerBalanceBefore","customerBalanceAfter",
    "payableOutstandingBefore","payableOutstandingAfter",
    "interOutstandingBefore","interOutstandingAfter",
    "actorName","createdBy")
  values (
    p_id, p_credit_shop_id, p_payable_shop_id, p_customer_id,
    v_check.customer_name, p_payable_target_type, p_payable_target_id,
    v_check.payable_label,
    v_check.inter_receivable_id, v_check.inter_receivable_name,
    v_check.inter_payable_id, v_check.inter_payable_name,
    p_amount, v_date,
    nullif(btrim(coalesce(p_reference,'')), ''),
    nullif(btrim(coalesce(p_note,'')), ''),
    'posted', 1,
    'contra-credit:' || p_id,
    case when p_payable_target_type = 'vendorBill'
         then 'contra-billpay:' || p_id end,
    case when p_payable_target_type <> 'vendorBill'
         then 'contra-liabpay:' || p_id end,
    v_check.waiver_id, v_check.waiver_mode,
    v_check.customer_balance,
    round((v_check.customer_balance
      + case when v_check.waiver_mode = 'reversedConsistent'
             then p_amount else 0 end - p_amount) * 100) / 100,
    v_check.payable_outstanding,
    round((v_check.payable_outstanding - p_amount) * 100) / 100,
    v_check.inter_outstanding,
    round((v_check.inter_outstanding + p_amount) * 100) / 100,
    private.balance_sheet_actor(), auth.uid()::text)
  returning * into v_row;
  perform private.contra_settlement_apply(v_row, 1, 'r1');
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.create_contra_settlement(text,uuid,uuid,text,text,text,numeric,timestamptz,text,text,numeric,numeric,numeric)
  from public, anon;
grant execute on function public.create_contra_settlement(text,uuid,uuid,text,text,text,numeric,timestamptz,text,text,numeric,numeric,numeric)
  to authenticated;

-- Edit amount/date/reference/note: undo every leg, re-validate against
-- the restored balances, re-apply. Parties cannot change here;
-- reverse and record a new settlement instead.
create or replace function public.update_contra_settlement(
  p_id text, p_credit_shop_id uuid, p_amount numeric,
  p_settlement_date timestamptz default now(),
  p_reference text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.contra_settlements%rowtype;
  v_row public.contra_settlements%rowtype;
  v_check record;
begin
  perform private.balance_sheet_admin(p_credit_shop_id);
  select * into v_old from public.contra_settlements
   where id = p_id and "creditShopId" = p_credit_shop_id for update;
  if not found then
    raise exception 'Contra settlement not found in this shop (edit it from the credit shop).'
      using errcode = '22023';
  end if;
  if v_old.status <> 'posted' then
    raise exception 'A reversed settlement cannot be edited.' using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('contra_settlements', v_old.id, p_credit_shop_id,
          to_jsonb(v_old), auth.uid(), 'before contra settlement edit'),
         ('contra_settlements', v_old.id, v_old."payableShopId",
          to_jsonb(v_old), auth.uid(), 'before contra settlement edit (other shop)');
  perform private.contra_settlement_apply(
    v_old, -1, 'undo-r' || v_old.revision::text, 'contra settlement edited');
  select * into v_check from private.contra_settlement_validate(
    p_credit_shop_id, v_old."payableShopId", v_old."customerId",
    v_old."payableTargetType", v_old."payableTargetId", p_amount,
    coalesce(p_settlement_date, v_old."settlementDate"), null, null, null);
  update public.contra_settlements set
    "customerName" = v_check.customer_name,
    "payableLabel" = v_check.payable_label,
    "interReceivableAccountId" = v_check.inter_receivable_id,
    "interReceivableName" = v_check.inter_receivable_name,
    "interPayableAccountId" = v_check.inter_payable_id,
    "interPayableName" = v_check.inter_payable_name,
    amount = p_amount,
    "settlementDate" = coalesce(p_settlement_date, "settlementDate"),
    reference = nullif(btrim(coalesce(p_reference,'')), ''),
    note = nullif(btrim(coalesce(p_note,'')), ''),
    revision = revision + 1,
    "waiverId" = v_check.waiver_id, "waiverMode" = v_check.waiver_mode,
    "customerBalanceBefore" = v_check.customer_balance,
    "customerBalanceAfter" = round((v_check.customer_balance
      + case when v_check.waiver_mode = 'reversedConsistent'
             then p_amount else 0 end - p_amount) * 100) / 100,
    "payableOutstandingBefore" = v_check.payable_outstanding,
    "payableOutstandingAfter" = round((v_check.payable_outstanding - p_amount) * 100) / 100,
    "interOutstandingBefore" = v_check.inter_outstanding,
    "interOutstandingAfter" = round((v_check.inter_outstanding + p_amount) * 100) / 100,
    "actorName" = private.balance_sheet_actor(), "updatedAt" = now()
  where id = p_id returning * into v_row;
  perform private.contra_settlement_apply(
    v_row, 1, 'r' || v_row.revision::text);
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.update_contra_settlement(text,uuid,numeric,timestamptz,text,text)
  from public, anon;
grant execute on function public.update_contra_settlement(text,uuid,numeric,timestamptz,text,text)
  to authenticated;

create or replace function public.reverse_contra_settlement(
  p_id text, p_credit_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.contra_settlements%rowtype;
begin
  perform private.balance_sheet_admin(p_credit_shop_id);
  select * into v_row from public.contra_settlements
   where id = p_id and "creditShopId" = p_credit_shop_id for update;
  if not found then
    raise exception 'Contra settlement not found in this shop (reverse it from the credit shop).'
      using errcode = '22023';
  end if;
  if v_row.status = 'reversed' then
    return jsonb_build_object('status','duplicate','settlement',to_jsonb(v_row));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('contra_settlements', v_row.id, p_credit_shop_id, to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'contra settlement reversed')),
         ('contra_settlements', v_row.id, v_row."payableShopId", to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'contra settlement reversed (other shop)'));
  perform private.contra_settlement_apply(
    v_row, -1, 'reverse-r' || v_row.revision::text,
    coalesce(nullif(btrim(coalesce(p_reason,'')),''),
             'contra settlement reversed'));
  update public.contra_settlements set
    status = 'reversed', "reversedBy" = auth.uid()::text,
    "reversedByName" = private.balance_sheet_actor(), "reversedAt" = now(),
    "reverseReason" = nullif(btrim(coalesce(p_reason,'')), ''),
    "updatedAt" = now()
  where id = p_id returning * into v_row;
  return jsonb_build_object('status','applied','settlement',to_jsonb(v_row));
end $$;
revoke all on function public.reverse_contra_settlement(text,uuid,text) from public, anon;
grant execute on function public.reverse_contra_settlement(text,uuid,text) to authenticated;

create or replace function public.delete_contra_settlement(
  p_id text, p_credit_shop_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.contra_settlements%rowtype;
begin
  perform private.balance_sheet_admin(p_credit_shop_id);
  select * into v_row from public.contra_settlements
   where id = p_id and "creditShopId" = p_credit_shop_id for update;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  if v_row.status = 'posted' then
    perform private.contra_settlement_apply(
      v_row, -1, 'delete-r' || v_row.revision::text,
      coalesce(nullif(btrim(coalesce(p_reason,'')),''),
               'contra settlement deleted'));
  end if;
  insert into private.deleted_rows ("table","rowId","shopId","row","deletedBy",reason)
  values ('contra_settlements', v_row.id, p_credit_shop_id, to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'contra settlement deleted')),
         ('contra_settlements', v_row.id, v_row."payableShopId", to_jsonb(v_row),
          auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''),
                                'contra settlement deleted (other shop)'));
  perform set_config('app.contra_settlement', 'on', true);
  delete from public.liability_payments where id = v_row."liabilityPaymentId";
  perform set_config('app.contra_settlement', '', true);
  delete from public.contra_settlements where id = p_id;
  return jsonb_build_object('status','applied');
end $$;
revoke all on function public.delete_contra_settlement(text,uuid,text) from public, anon;
grant execute on function public.delete_contra_settlement(text,uuid,text) to authenticated;

-- Options for the Manage Cash modal + history (either side, admin).
-- Customers: stored balance above zero, or a posted waiver exists
-- (balance may already read 0 while the user confirms it is owed).
create or replace function public.get_contra_settlement_options(p_shop_id uuid)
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
    'customers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name,
        'creditBalance', round(coalesce(c."creditBalance",0) * 100) / 100,
        'derivedBalance', private.contra_customer_derived(p_shop_id, c.id),
        'postedWaivers', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', w.id, 'amount', w.amount, 'reason', w.reason,
            'occurredAt', w."occurredAt") order by w."occurredAt" desc)
            from public.credit_waivers w
           where w."shopId" = p_shop_id and w."customerId" = c.id
             and w.status = 'posted'), '[]'::jsonb))
        order by lower(c.name))
        from public.customers c
       where c."shopId" = p_shop_id and c."deletedAt" is null
         and (coalesce(c."creditBalance",0) > 0 or exists (
           select 1 from public.credit_waivers w
            where w."shopId" = p_shop_id and w."customerId" = c.id
              and w.status = 'posted'))
    ), '[]'::jsonb),
    'otherShops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'shopId', o.shop_id,
        'shopName', private.transfer_shop_name(o.shop_id),
        'interReceivable', (
          select jsonb_build_object('id', a.id, 'name', a.name,
                                    'outstanding', round(a.balance * 100) / 100)
            from public.finance_accounts a
           where a."ownerShopId" = p_shop_id
             and a."counterpartyShopId" = o.shop_id
             and a."accountClass" = 'otherCurrentAsset' and not a."isArchived"),
        'interPayable', (
          select jsonb_build_object('id', a.id, 'name', a.name,
                                    'outstanding', round((-a.balance) * 100) / 100)
            from public.finance_accounts a
           where a."ownerShopId" = o.shop_id
             and a."counterpartyShopId" = p_shop_id
             and a."accountClass" = 'currentLiability' and not a."isArchived"),
        'payables', coalesce((
          select jsonb_agg(x order by x->>'label') from (
            select jsonb_build_object(
              'targetType', 'vendorBill', 'targetId', b.id,
              'label', coalesce(v.name, 'Vendor') || ' — ' ||
                coalesce(nullif(btrim(b.description), ''), b.category),
              'category', 'Vendor bill',
              'outstanding', round((b.amount - b."amountPaid") * 100) / 100
            ) as x
              from public.bills b
              left join public.vendors v on v.id = b."vendorId"
             where b."shopId" = o.shop_id and b.status in ('unpaid','partly_paid')
            union all
            select jsonb_build_object(
              'targetType', 'openingEntry', 'targetId', e.id,
              'label', concat_ws(' — ', e."accountName", e."counterpartyName"),
              'category', 'Person / term-loan liability',
              'outstanding', private.liability_outstanding(o.shop_id, 'openingEntry', e.id, null)
            )
              from public.balance_sheet_opening_entries e
             where e."shopId" = o.shop_id and e.status = 'posted'
               and e.section in ('currentLiabilities','nonCurrentLiabilities')
               and e."accountType" not in
                   ('interShopPayable','interShopPayableAdjustment',
                    'interShopReceivable','interShopReceivableAdjustment')
            union all
            select jsonb_build_object(
              'targetType', 'financeAccount', 'targetId', a.id,
              'label', a.name,
              'category', 'Liability account',
              'outstanding', round((-a.balance) * 100) / 100
            )
              from public.finance_accounts a
             where a."ownerShopId" = o.shop_id
               and a."accountClass" = 'currentLiability' and not a."isArchived"
               and a."counterpartyShopId" is null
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
        'creditShopName', private.transfer_shop_name(s."creditShopId"),
        'payableShopName', private.transfer_shop_name(s."payableShopId"),
        'isCreditShop', s."creditShopId" = p_shop_id)
        order by s."settlementDate" desc, s."createdAt" desc)
        from public.contra_settlements s
       where s."creditShopId" = p_shop_id or s."payableShopId" = p_shop_id
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_contra_settlement_options(uuid) from public, anon;
grant execute on function public.get_contra_settlement_options(uuid) to authenticated;

commit;
