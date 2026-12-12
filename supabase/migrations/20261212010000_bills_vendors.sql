-- Created by Muse (Sheru) — Muse SQL 1: Bills & Vendors tables
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212010000_bills_vendors.sql
-- Bills & Vendors, step 1: tables only. RPCs and UI follow.
--
-- User design (12 Dec 2026):
--   * Expenses page gains Bills + Vendors, like QuickBooks/Xero.
--   * Paid cash/online = Expense. Not paid = Bill.
--   * Recurring bills auto-create; unpaid previous bills stay in the
--     vendor ledger and the payable balance carries forward.
--   * Vendor for each bill/expense; vendor ledger in Reports.
--   * Cashier can CREATE bills only; admin only can PAY bills.
--   * Inventory purchase bill/expense: line items from products
--     (product, units, unit price, line total), stock auto-updates,
--     product cost = weighted average. Non-inventory stays simple.
--
-- How to run (when approved): Supabase SQL Editor -> paste -> Run.
-- Safe to run more than once. One transaction.
-- =====================================================================

begin;

set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null then
    raise exception 'apply earlier security migrations first';
  end if;
end $$;

-- Vendors (suppliers / people we pay). New clean table; the old
-- suppliers table uses snake_case shop_id and is left untouched here.
create table if not exists public.vendors (
  "id"        text primary key,
  "shopId"    uuid not null references auth.users(id),
  "name"      text not null check (coalesce(btrim("name"), '') <> ''),
  "phone"     text,
  "email"     text,
  "notes"     text,
  "isActive"  boolean not null default true,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index if not exists vendors_shop_idx on public.vendors ("shopId", "isActive");

-- Recurring bill templates
create table if not exists public.recurring_bills (
  "id"          text primary key,
  "shopId"      uuid not null references auth.users(id),
  "vendorId"    text not null references public.vendors("id"),
  "category"    text not null default 'Miscellaneous',
  "description" text not null default '',
  "amount"      numeric not null check ("amount" > 0),
  "frequency"   text not null default 'monthly' check ("frequency" in ('monthly','weekly')),
  "dueDay"      integer check ("dueDay" between 1 and 31),
  "nextDueDate" date not null,
  "isActive"    boolean not null default true,
  "createdBy"   text,
  "createdAt"   timestamptz not null default now(),
  "updatedAt"   timestamptz not null default now()
);
create index if not exists recurring_bills_shop_idx
  on public.recurring_bills ("shopId", "isActive", "nextDueDate");

-- Bills (unpaid / partly paid / paid). kind: 'expense' simple, 'inventory' with items.
create table if not exists public.bills (
  "id"                  text primary key,
  "shopId"              uuid not null references auth.users(id),
  "vendorId"            text not null references public.vendors("id"),
  "kind"                text not null default 'expense' check ("kind" in ('expense','inventory')),
  "category"            text not null default 'Miscellaneous',
  "description"         text not null default '',
  "amount"              numeric not null check ("amount" > 0),
  "amountPaid"          numeric not null default 0 check ("amountPaid" >= 0),
  "billDate"            timestamptz not null default now(),
  "dueDate"             date,
  "status"              text not null default 'unpaid'
                        check ("status" in ('unpaid','partly_paid','paid','void')),
  "recurringTemplateId" text references public.recurring_bills("id"),
  "recurringPeriod"     text,
  "actorName"           text,
  "actorRole"           text,
  "createdBy"           text,
  "createdAt"           timestamptz not null default now(),
  "updatedAt"           timestamptz not null default now(),
  check ("amountPaid" <= "amount")
);
create index if not exists bills_shop_status_idx
  on public.bills ("shopId", "status", "dueDate");
create index if not exists bills_vendor_idx on public.bills ("vendorId", "billDate");
-- Idempotent recurring generation: one bill per template per period.
create unique index if not exists bills_recurring_period_uidx
  on public.bills ("recurringTemplateId", "recurringPeriod")
  where "recurringTemplateId" is not null and "recurringPeriod" is not null;

-- Inventory purchase line items for a bill. Product must already exist
-- in Products (user rule: new products are added in Products, never in
-- the bill form). Units = total units
-- (coils: total coils, not boxes). Stock + weighted-average cost are
-- applied by the create-bill RPC in the same transaction.
create table if not exists public.bill_items (
  "id"          text primary key,
  "shopId"      uuid not null references auth.users(id),
  "billId"      text not null references public.bills("id") on delete cascade,
  "productId"   text not null references public.products("id"),
  "productName" text not null default '',
  "units"       numeric not null check ("units" > 0),
  "unitPrice"   numeric not null check ("unitPrice" >= 0),
  "lineTotal"   numeric not null check ("lineTotal" >= 0),
  "createdAt"   timestamptz not null default now()
);
create index if not exists bill_items_bill_idx on public.bill_items ("billId");

-- Bill payments (admin only, enforced in RPC). Each payment also
-- creates a finance transaction debiting the paid-from account.
create table if not exists public.bill_payments (
  "id"                   text primary key,
  "shopId"               uuid not null references auth.users(id),
  "billId"               text not null references public.bills("id"),
  "vendorId"             text not null references public.vendors("id"),
  "amount"               numeric not null check ("amount" > 0),
  "paidFromAccountId"    text references public.finance_accounts("id"),
  "financeTransactionId" text,
  "paymentDate"          timestamptz not null default now(),
  "actorName"            text,
  "actorRole"            text,
  "createdBy"            text,
  "createdAt"            timestamptz not null default now()
);
create index if not exists bill_payments_bill_idx on public.bill_payments ("billId");
create index if not exists bill_payments_vendor_idx
  on public.bill_payments ("vendorId", "paymentDate");

-- Paid expenses can name a vendor too (nullable: old rows stay valid).
alter table public.expenses
  add column if not exists "vendorId" text references public.vendors("id");

-- Row level security: shop members can READ; all writes go through
-- SECURITY DEFINER RPCs added in the next migration.
alter table public.vendors         enable row level security;
alter table public.recurring_bills enable row level security;
alter table public.bills           enable row level security;
alter table public.bill_items      enable row level security;
alter table public.bill_payments   enable row level security;

drop policy if exists vendors_select on public.vendors;
create policy vendors_select on public.vendors
  for select using (private.is_shop_member("shopId"));
drop policy if exists recurring_bills_select on public.recurring_bills;
create policy recurring_bills_select on public.recurring_bills
  for select using (private.is_shop_member("shopId"));
drop policy if exists bills_select on public.bills;
create policy bills_select on public.bills
  for select using (private.is_shop_member("shopId"));
drop policy if exists bill_items_select on public.bill_items;
create policy bill_items_select on public.bill_items
  for select using (private.is_shop_member("shopId"));
drop policy if exists bill_payments_select on public.bill_payments;
create policy bill_payments_select on public.bill_payments
  for select using (private.is_shop_member("shopId"));

grant select on table public.vendors, public.recurring_bills, public.bills,
  public.bill_items, public.bill_payments to authenticated;

commit;
