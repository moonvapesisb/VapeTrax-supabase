-- Created by Muse (Sheru) — Muse SQL 27: Moon Points loyalty
-- Status: Not run yet.
-- =====================================================================
-- Moon Points (approved by Talha 16 Dec 2026):
--   full refill 3ml = Rs 300 (Rs 100/ml); 1ml refill = 10 points;
--   full refill = 30 points; 300 points = free refill or Rs 300 off;
--   1 point = Rs 1; refill/service earn 10%, bottle/coil/device 5%;
--   redeem min 100 points, max 50% of bill, free refill 100%;
--   shared customer across Hostelcity + Barakahu (mobile/QR), with
--   shop-wise ledger + liability; points expire 6 months after
--   earning; no points on employee allowance, unpaid credit or the
--   redeemed/free portion; returns/sale deletes reverse points;
--   cashier cannot manually add points; admin edit/delete/adjust/
--   reverse only, with reason + confirmation in the app.
--
-- Every rule is admin-configurable in versioned, effective-dated
-- settings (global, or a per-shop override): refill ml/price, points
-- per ml, category %, point value, free-refill threshold, min/max
-- redemption, expiry months, shared vs per-shop redemption, per-shop
-- and per-category enable switches. Existing points keep the value
-- and expiry they were earned with (lots snapshot both): a settings
-- change applies to new earning only. Every settings change is
-- audited (who, old -> new, when).
--
-- Money semantics: a redemption is a discount settled from the points
-- liability, never cash. The sale totalAmount is the payable after
-- the points discount (cash/online/credit legs sum to it, COGS is
-- unchanged, profit = payable - COGS); gross, redeemed points/value
-- and earned points are stored on the sale row and in the ledger.
-- Earn is scaled by the paid cash/online fraction of the gross bill,
-- so credit and redeemed portions earn nothing.
--
-- Sale integration: process_checkout itself is NOT replaced (no copy
-- drift). The POS queue calls process_checkout_with_loyalty with the
-- same arguments plus p_loyalty {customerId, redeemPoints,
-- redeemValueRs, freeRefill}; the wrapper validates/recomputes
-- points server-side (settings effective at the sale date, so an
-- offline-queued sale syncs under the rules it was sold under), calls
-- process_checkout, then posts redeem/earn in the SAME transaction.
-- A duplicate sale id with loyalty already posted is a no-op.
--
-- Website portal contract: loyalty_portal_login(p_mobile, p_pin)
-- returns jsonb {customer:{name,mobile,qr_code}, balance_points,
-- balance_value, free_refill_threshold, full_refill_ml,
-- stamps_progress:{points,threshold,stamps,totalStamps,label},
-- history:[{created_at,shop,type,points,description,expiry}]}.
-- Security definer, PIN verified against a pgcrypto bcrypt hash,
-- callable by anon with the public anon key (no service key in the
-- website). Every failure (unknown mobile, wrong PIN, inactive, no
-- PIN, locked) returns the same generic {error:'Invalid mobile or
-- PIN'} -- returned, not raised, so the failed-attempt counter
-- commits. Throttling: 5 failures within 15 minutes locks that
-- mobile for 15 minutes (correct PIN also refused, same generic
-- error, lock not extended); a successful login clears the counter.
--
-- Refill price correction: products."pricePerMl" is the per-ml refill
-- rate (POS/allowance fall back to Rs 100/ml when it is 0/unset).
-- Rows still at the old Rs 20/ml are corrected to Rs 100/ml below,
-- guarded to exactly "pricePerMl" = 20 e-liquid rows; existing sales
-- and allowance history are untouched (they store their own prices).
-- Pre-check before running (optional):
--   select "shopId", count(*) from public.products
--    where category = 'e-liquid' and "pricePerMl" = 20 group by 1;
--
-- Apply after Muse SQL 26. Safe to run more than once.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('public.process_checkout(text,jsonb,jsonb,jsonb,jsonb,text,numeric)') is null
     or to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.is_cashier()') is null
     or to_regclass('private.deleted_rows') is null
     or to_regclass('public.sales') is null
     or to_regclass('public.products') is null
     or to_regclass('public.settings') is null
     or to_regclass('public.employee_allowances') is null then
    raise exception 'apply Muse SQL 7/16-26 first';
  end if;
end $$;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.loyalty_settings (
  id                          text primary key,
  "shopId"                    uuid references auth.users(id),
  version                     integer not null default 1,
  "effectiveFrom"             timestamptz not null default now(),
  enabled                     boolean not null default true,
  "sharedCustomers"           boolean not null default true,
  "fullRefillMl"              numeric not null default 3 check ("fullRefillMl" > 0),
  "refillPricePerMl"          numeric not null default 100 check ("refillPricePerMl" >= 0),
  "pointsPerMl"               numeric not null default 10 check ("pointsPerMl" >= 0),
  "refillPercent"             numeric not null default 10 check ("refillPercent" between 0 and 100),
  "servicePercent"            numeric not null default 10 check ("servicePercent" between 0 and 100),
  "bottlePercent"             numeric not null default 5 check ("bottlePercent" between 0 and 100),
  "coilPercent"               numeric not null default 5 check ("coilPercent" between 0 and 100),
  "devicePercent"             numeric not null default 5 check ("devicePercent" between 0 and 100),
  "otherPercent"              numeric not null default 0 check ("otherPercent" between 0 and 100),
  "pointValueRs"              numeric not null default 1 check ("pointValueRs" > 0),
  "freeRefillThresholdPoints" numeric not null default 300 check ("freeRefillThresholdPoints" > 0),
  "minRedeemPoints"           numeric not null default 100 check ("minRedeemPoints" >= 0),
  "maxRedeemPercent"          numeric not null default 50 check ("maxRedeemPercent" between 0 and 100),
  "expiryMonths"              numeric not null default 6 check ("expiryMonths" > 0),
  "refillEnabled"             boolean not null default true,
  "serviceEnabled"            boolean not null default true,
  "bottleEnabled"             boolean not null default true,
  "coilEnabled"               boolean not null default true,
  "deviceEnabled"             boolean not null default true,
  "otherEnabled"              boolean not null default false,
  "enabledShopIds"            jsonb,
  "actorName"                 text,
  "createdBy"                 text,
  "createdAt"                 timestamptz not null default now(),
  "updatedAt"                 timestamptz not null default now()
);
create index if not exists loyalty_settings_effective_idx
  on public.loyalty_settings ("shopId", "effectiveFrom" desc, "createdAt" desc);

create table if not exists public.loyalty_customers (
  id                 text primary key,
  name               text not null,
  "mobileNormalized" text not null unique,
  "mobileDisplay"    text,
  email              text,
  "qrCode"           text not null unique,
  "pinHash"          text,
  "isActive"         boolean not null default true,
  "createdShopId"    uuid references auth.users(id),
  "actorName"        text,
  "createdBy"        text,
  "createdAt"        timestamptz not null default now(),
  "updatedAt"        timestamptz not null default now()
);

create table if not exists public.loyalty_ledger (
  id                     text primary key,
  "customerId"           text not null references public.loyalty_customers(id),
  "shopId"               uuid references auth.users(id),
  type                   text not null check (type in
                           ('earn','redeem','expire','reverse','adjust')),
  points                 numeric not null,
  "valueRs"              numeric not null default 0,
  "balanceAfter"         numeric not null default 0,
  "saleId"               text,
  "settingsId"           text,
  description            text,
  reason                 text,
  "reversesLedgerId"     text,
  "reversedByLedgerId"   text,
  "expiresAt"            timestamptz,
  "actorName"            text,
  "createdBy"            text,
  "createdAt"            timestamptz not null default now()
);
create index if not exists loyalty_ledger_customer_idx
  on public.loyalty_ledger ("customerId", "createdAt" desc);
create index if not exists loyalty_ledger_shop_idx
  on public.loyalty_ledger ("shopId", type, "createdAt" desc);
create index if not exists loyalty_ledger_sale_idx
  on public.loyalty_ledger ("saleId") where "saleId" is not null;
create unique index if not exists loyalty_ledger_sale_type_unique
  on public.loyalty_ledger ("saleId", type)
  where "saleId" is not null and type in ('earn','redeem');

-- One lot per earn/adjust-positive: FIFO expiry, value snapshot
-- (grandfathering), shop-wise liability. A reversal clawing back
-- points already spent leaves a negative lot (points debt, no
-- expiry); the balance check stops spending past it.
create table if not exists public.loyalty_points_lots (
  id                text primary key,
  "customerId"      text not null references public.loyalty_customers(id),
  "shopId"          uuid references auth.users(id),
  "sourceLedgerId"  text,
  "saleId"          text,
  "pointsOriginal"  numeric not null,
  "pointsRemaining" numeric not null,
  "pointValueRs"    numeric not null default 1,
  "earnedAt"        timestamptz not null default now(),
  "expiresAt"       timestamptz,
  "createdAt"       timestamptz not null default now()
);
create index if not exists loyalty_lots_customer_idx
  on public.loyalty_points_lots ("customerId", "expiresAt", "earnedAt");
create index if not exists loyalty_lots_shop_idx
  on public.loyalty_points_lots ("shopId");

create table if not exists public.loyalty_lot_allocations (
  id          text primary key,
  "ledgerId"  text not null,
  "lotId"     text not null references public.loyalty_points_lots(id),
  points      numeric not null check (points > 0),
  "createdAt" timestamptz not null default now()
);
create index if not exists loyalty_allocations_ledger_idx
  on public.loyalty_lot_allocations ("ledgerId");

create table if not exists public.loyalty_settings_audit (
  id           text primary key,
  "settingsId" text,
  "shopId"     uuid,
  action       text not null check (action in ('create','update','delete','seed')),
  "oldValue"   jsonb,
  "newValue"   jsonb,
  reason       text,
  "actorName"  text,
  "createdBy"  text,
  "createdAt"  timestamptz not null default now()
);
create index if not exists loyalty_settings_audit_idx
  on public.loyalty_settings_audit ("createdAt" desc);

-- Website portal PIN throttling, keyed by normalized mobile (counts
-- unknown mobiles too, so probing is throttled the same way).
create table if not exists public.loyalty_portal_attempts (
  "mobileNormalized" text primary key,
  "failedAttempts"   integer not null default 0 check ("failedAttempts" >= 0),
  "lockedUntil"      timestamptz,
  "lastFailedAt"     timestamptz,
  "updatedAt"        timestamptz not null default now()
);

-- Sale-row snapshot of the points movement (receipt + reversal).
alter table public.sales
  add column if not exists "loyaltyCustomerId"   text,
  add column if not exists "loyaltyGrossAmount"  numeric,
  add column if not exists "loyaltyRedeemPoints" numeric,
  add column if not exists "loyaltyRedeemValue"  numeric,
  add column if not exists "loyaltyEarnPoints"   numeric;

-- RLS: admin read only; every write goes through the RPCs below
-- (cashier lookup/create/earn/redeem only via those RPCs, no direct
-- ledger writes for anyone).
alter table public.loyalty_settings enable row level security;
alter table public.loyalty_customers enable row level security;
alter table public.loyalty_ledger enable row level security;
alter table public.loyalty_points_lots enable row level security;
alter table public.loyalty_lot_allocations enable row level security;
alter table public.loyalty_settings_audit enable row level security;
alter table public.loyalty_portal_attempts enable row level security;

drop policy if exists loyalty_settings_select on public.loyalty_settings;
create policy loyalty_settings_select on public.loyalty_settings
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_customers_select on public.loyalty_customers;
create policy loyalty_customers_select on public.loyalty_customers
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_ledger_select on public.loyalty_ledger;
create policy loyalty_ledger_select on public.loyalty_ledger
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_points_lots_select on public.loyalty_points_lots;
create policy loyalty_points_lots_select on public.loyalty_points_lots
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_lot_allocations_select on public.loyalty_lot_allocations;
create policy loyalty_lot_allocations_select on public.loyalty_lot_allocations
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_settings_audit_select on public.loyalty_settings_audit;
create policy loyalty_settings_audit_select on public.loyalty_settings_audit
  for select using (auth.uid() is not null and not private.is_cashier());
drop policy if exists loyalty_portal_attempts_select on public.loyalty_portal_attempts;
create policy loyalty_portal_attempts_select on public.loyalty_portal_attempts
  for select using (auth.uid() is not null and not private.is_cashier());

revoke all on table public.loyalty_settings, public.loyalty_customers,
  public.loyalty_ledger, public.loyalty_points_lots,
  public.loyalty_lot_allocations, public.loyalty_settings_audit,
  public.loyalty_portal_attempts
  from public, anon;
grant select on table public.loyalty_settings, public.loyalty_customers,
  public.loyalty_ledger, public.loyalty_points_lots,
  public.loyalty_lot_allocations, public.loyalty_settings_audit,
  public.loyalty_portal_attempts
  to authenticated;

-- Approved default settings (global), effective from approval date.
insert into public.loyalty_settings (
  id, "shopId", version, "effectiveFrom", "actorName", "createdBy",
  "createdAt", "updatedAt")
values (
  'moon-points-settings-v1', null, 1, '2026-12-16T00:00:00+05:00',
  'System (Muse SQL 27)', null,
  '2026-12-16T00:00:00+05:00', '2026-12-16T00:00:00+05:00')
on conflict (id) do nothing;

insert into public.loyalty_settings_audit (
  id, "settingsId", "shopId", action, "oldValue", "newValue", reason,
  "actorName", "createdBy", "createdAt")
values (
  'moon-points-settings-v1-seed', 'moon-points-settings-v1', null, 'seed',
  null,
  '{"enabled":true,"sharedCustomers":true,"fullRefillMl":3,"refillPricePerMl":100,"pointsPerMl":10,"refillPercent":10,"servicePercent":10,"bottlePercent":5,"coilPercent":5,"devicePercent":5,"otherPercent":0,"pointValueRs":1,"freeRefillThresholdPoints":300,"minRedeemPoints":100,"maxRedeemPercent":50,"expiryMonths":6}'::jsonb,
  'Approved Moon Points defaults (Talha, 16 Dec 2026)',
  'System (Muse SQL 27)', null, '2026-12-16T00:00:00+05:00')
on conflict (id) do nothing;

-- Refill price correction, guarded to the old Rs 20/ml rate only.
update public.products
   set "pricePerMl" = 100, "updatedAt" = now()
 where category = 'e-liquid' and "pricePerMl" = 20;

-- ---------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------
create or replace function private.loyalty_actor()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select username from public.profiles where id = auth.uid()),
    auth.uid()::text)
$$;
revoke all on function private.loyalty_actor() from public, anon, authenticated;

create or replace function private.loyalty_require_member(p_shop uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.is_shop_member(p_shop) then
    raise exception 'Unauthorized shop access' using errcode = '42501';
  end if;
end $$;
revoke all on function private.loyalty_require_member(uuid)
  from public, anon, authenticated;

create or replace function private.loyalty_require_admin(p_shop uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or private.is_cashier()
     or not private.legacy_is_shop_admin(p_shop) then
    raise exception 'Only the shop admin can do this Moon Points action.'
      using errcode = '42501';
  end if;
end $$;
revoke all on function private.loyalty_require_admin(uuid)
  from public, anon, authenticated;

/** 0300-1234567 / +92 300 1234567 / 3001234567 -> 923001234567. */
create or replace function private.loyalty_normalize_mobile(p_mobile text)
returns text language plpgsql immutable security definer set search_path = '' as $$
declare v text := regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g');
begin
  if v like '0092%' then v := substr(v, 3); end if;
  if v like '0%' then v := '92' || substr(v, 2);
  elsif length(v) = 10 and v like '3%' then v := '92' || v;
  end if;
  if v !~ '^92\d{10}$' then return null; end if;
  return v;
end $$;
revoke all on function private.loyalty_normalize_mobile(text)
  from public, anon, authenticated;

/**
 * Settings effective for a shop at a moment: the shop's own override
 * when one is effective, otherwise the global version. Falls back to
 * the earliest version so a backdated sale still resolves.
 */
create or replace function private.loyalty_settings_row(
  p_shop uuid, p_at timestamptz)
returns public.loyalty_settings
language plpgsql stable security definer set search_path = '' as $$
declare v_row public.loyalty_settings%rowtype;
begin
  select * into v_row from public.loyalty_settings
   where "shopId" = p_shop and "effectiveFrom" <= p_at
   order by "effectiveFrom" desc, "createdAt" desc limit 1;
  if found then return v_row; end if;
  select * into v_row from public.loyalty_settings
   where "shopId" is null and "effectiveFrom" <= p_at
   order by "effectiveFrom" desc, "createdAt" desc limit 1;
  if found then return v_row; end if;
  select * into v_row from public.loyalty_settings
   where "shopId" is null
   order by "effectiveFrom" asc, "createdAt" asc limit 1;
  return v_row;
end $$;
revoke all on function private.loyalty_settings_row(uuid, timestamptz)
  from public, anon, authenticated;

create or replace function private.loyalty_settings_json(
  p_row public.loyalty_settings)
returns jsonb language sql immutable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_row.id, 'shopId', p_row."shopId", 'version', p_row.version,
    'effectiveFrom', p_row."effectiveFrom",
    'enabled', p_row.enabled, 'sharedCustomers', p_row."sharedCustomers",
    'fullRefillMl', p_row."fullRefillMl",
    'refillPricePerMl', p_row."refillPricePerMl",
    'pointsPerMl', p_row."pointsPerMl",
    'refillPercent', p_row."refillPercent",
    'servicePercent', p_row."servicePercent",
    'bottlePercent', p_row."bottlePercent",
    'coilPercent', p_row."coilPercent",
    'devicePercent', p_row."devicePercent",
    'otherPercent', p_row."otherPercent",
    'pointValueRs', p_row."pointValueRs",
    'freeRefillThresholdPoints', p_row."freeRefillThresholdPoints",
    'minRedeemPoints', p_row."minRedeemPoints",
    'maxRedeemPercent', p_row."maxRedeemPercent",
    'expiryMonths', p_row."expiryMonths",
    'refillEnabled', p_row."refillEnabled",
    'serviceEnabled', p_row."serviceEnabled",
    'bottleEnabled', p_row."bottleEnabled",
    'coilEnabled', p_row."coilEnabled",
    'deviceEnabled', p_row."deviceEnabled",
    'otherEnabled', p_row."otherEnabled",
    'enabledShopIds', p_row."enabledShopIds")
$$;
revoke all on function private.loyalty_settings_json(public.loyalty_settings)
  from public, anon, authenticated;

/** Merge admin-supplied settings json over a base row, with validation. */
create or replace function private.loyalty_settings_from_json(
  p_json jsonb, p_base public.loyalty_settings)
returns public.loyalty_settings
language plpgsql immutable security definer set search_path = '' as $$
declare
  v public.loyalty_settings%rowtype := p_base;
  j jsonb := coalesce(p_json, '{}'::jsonb);
begin
  if j ? 'enabled' then v.enabled := (j->>'enabled')::boolean; end if;
  if j ? 'sharedCustomers' then v."sharedCustomers" := (j->>'sharedCustomers')::boolean; end if;
  if j ? 'fullRefillMl' then v."fullRefillMl" := (j->>'fullRefillMl')::numeric; end if;
  if j ? 'refillPricePerMl' then v."refillPricePerMl" := (j->>'refillPricePerMl')::numeric; end if;
  if j ? 'pointsPerMl' then v."pointsPerMl" := (j->>'pointsPerMl')::numeric; end if;
  if j ? 'refillPercent' then v."refillPercent" := (j->>'refillPercent')::numeric; end if;
  if j ? 'servicePercent' then v."servicePercent" := (j->>'servicePercent')::numeric; end if;
  if j ? 'bottlePercent' then v."bottlePercent" := (j->>'bottlePercent')::numeric; end if;
  if j ? 'coilPercent' then v."coilPercent" := (j->>'coilPercent')::numeric; end if;
  if j ? 'devicePercent' then v."devicePercent" := (j->>'devicePercent')::numeric; end if;
  if j ? 'otherPercent' then v."otherPercent" := (j->>'otherPercent')::numeric; end if;
  if j ? 'pointValueRs' then v."pointValueRs" := (j->>'pointValueRs')::numeric; end if;
  if j ? 'freeRefillThresholdPoints' then v."freeRefillThresholdPoints" := (j->>'freeRefillThresholdPoints')::numeric; end if;
  if j ? 'minRedeemPoints' then v."minRedeemPoints" := (j->>'minRedeemPoints')::numeric; end if;
  if j ? 'maxRedeemPercent' then v."maxRedeemPercent" := (j->>'maxRedeemPercent')::numeric; end if;
  if j ? 'expiryMonths' then v."expiryMonths" := (j->>'expiryMonths')::numeric; end if;
  if j ? 'refillEnabled' then v."refillEnabled" := (j->>'refillEnabled')::boolean; end if;
  if j ? 'serviceEnabled' then v."serviceEnabled" := (j->>'serviceEnabled')::boolean; end if;
  if j ? 'bottleEnabled' then v."bottleEnabled" := (j->>'bottleEnabled')::boolean; end if;
  if j ? 'coilEnabled' then v."coilEnabled" := (j->>'coilEnabled')::boolean; end if;
  if j ? 'deviceEnabled' then v."deviceEnabled" := (j->>'deviceEnabled')::boolean; end if;
  if j ? 'otherEnabled' then v."otherEnabled" := (j->>'otherEnabled')::boolean; end if;
  if j ? 'enabledShopIds' then
    v."enabledShopIds" := case
      when jsonb_typeof(j->'enabledShopIds') = 'array'
       and jsonb_array_length(j->'enabledShopIds') > 0
      then j->'enabledShopIds' else null end;
  end if;
  if v."fullRefillMl" is null or v."fullRefillMl" <= 0
     or v."refillPricePerMl" is null or v."refillPricePerMl" < 0
     or v."pointsPerMl" is null or v."pointsPerMl" < 0
     or v."pointValueRs" is null or v."pointValueRs" <= 0
     or v."freeRefillThresholdPoints" is null or v."freeRefillThresholdPoints" <= 0
     or v."minRedeemPoints" is null or v."minRedeemPoints" < 0
     or v."expiryMonths" is null or v."expiryMonths" <= 0
     or v."refillPercent" not between 0 and 100
     or v."servicePercent" not between 0 and 100
     or v."bottlePercent" not between 0 and 100
     or v."coilPercent" not between 0 and 100
     or v."devicePercent" not between 0 and 100
     or v."otherPercent" not between 0 and 100
     or v."maxRedeemPercent" not between 0 and 100 then
    raise exception 'Moon Points settings are out of range (percents 0-100, refill ml / point value / threshold / expiry above 0).'
      using errcode = '22023';
  end if;
  return v;
end $$;
revoke all on function private.loyalty_settings_from_json(jsonb, public.loyalty_settings)
  from public, anon, authenticated;

create or replace function private.loyalty_shop_enabled(
  p_settings public.loyalty_settings, p_shop uuid)
returns boolean language sql immutable security definer set search_path = '' as $$
  select p_settings.enabled and (
    p_settings."enabledShopIds" is null
    or jsonb_typeof(p_settings."enabledShopIds") <> 'array'
    or jsonb_array_length(p_settings."enabledShopIds") = 0
    or p_settings."enabledShopIds" @> jsonb_build_array(p_shop::text))
$$;
revoke all on function private.loyalty_shop_enabled(public.loyalty_settings, uuid)
  from public, anon, authenticated;

/** Spendable balance from lots (expired lots excluded, debt included). */
create or replace function private.loyalty_balance(p_customer text)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum("pointsRemaining"), 0)
    from public.loyalty_points_lots
   where "customerId" = p_customer
     and ("pointsRemaining" < 0 or "expiresAt" is null or "expiresAt" > now())
$$;
revoke all on function private.loyalty_balance(text)
  from public, anon, authenticated;

create or replace function private.loyalty_balance_value(p_customer text)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum("pointsRemaining" * "pointValueRs"), 0)
    from public.loyalty_points_lots
   where "customerId" = p_customer
     and ("pointsRemaining" < 0 or "expiresAt" is null or "expiresAt" > now())
$$;
revoke all on function private.loyalty_balance_value(text)
  from public, anon, authenticated;

create or replace function private.loyalty_customer_json(p_customer text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v public.loyalty_customers%rowtype;
begin
  select * into v from public.loyalty_customers where id = p_customer;
  if not found then return null; end if;
  return jsonb_build_object(
    'id', v.id, 'name', v.name,
    'mobile', v."mobileNormalized", 'mobileDisplay', v."mobileDisplay",
    'email', v.email, 'qrCode', v."qrCode", 'isActive', v."isActive",
    'hasPin', v."pinHash" is not null,
    'balancePoints', private.loyalty_balance(v.id),
    'balanceValue', private.loyalty_balance_value(v.id),
    'createdAt', v."createdAt");
end $$;
revoke all on function private.loyalty_customer_json(text)
  from public, anon, authenticated;

/**
 * Insert a ledger row AFTER the lot movement, so balanceAfter is the
 * true lot balance. Returns the ledger id.
 */
create or replace function private.loyalty_insert_ledger(
  p_id text, p_customer text, p_shop uuid, p_type text,
  p_points numeric, p_value_rs numeric, p_sale_id text,
  p_settings_id text, p_description text, p_reason text,
  p_reverses text, p_expires_at timestamptz)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_id text := coalesce(nullif(btrim(coalesce(p_id, '')), ''),
                              gen_random_uuid()::text);
begin
  insert into public.loyalty_ledger (
    id, "customerId", "shopId", type, points, "valueRs", "balanceAfter",
    "saleId", "settingsId", description, reason, "reversesLedgerId",
    "expiresAt", "actorName", "createdBy")
  values (
    v_id, p_customer, p_shop, p_type, p_points, coalesce(p_value_rs, 0),
    private.loyalty_balance(p_customer),
    p_sale_id, p_settings_id, p_description, p_reason, p_reverses,
    p_expires_at, private.loyalty_actor(), auth.uid()::text);
  return v_id;
end $$;
revoke all on function private.loyalty_insert_ledger(
  text, text, uuid, text, numeric, numeric, text, text, text, text, text,
  timestamptz) from public, anon, authenticated;

/** Expire due lots for one customer (lazy; also swept by admin). */
create or replace function private.loyalty_expire_due(p_customer text)
returns numeric language plpgsql volatile security definer set search_path = '' as $$
declare
  v_lot public.loyalty_points_lots%rowtype;
  v_total numeric := 0;
  v_ledger_id text;
begin
  for v_lot in
    select * from public.loyalty_points_lots
     where "customerId" = p_customer and "pointsRemaining" > 0
       and "expiresAt" is not null and "expiresAt" <= now()
     order by "expiresAt", "earnedAt", id
     for update
  loop
    update public.loyalty_points_lots
       set "pointsRemaining" = 0 where id = v_lot.id;
    v_ledger_id := gen_random_uuid()::text;
    insert into public.loyalty_lot_allocations (id, "ledgerId", "lotId", points)
    values (gen_random_uuid()::text, v_ledger_id, v_lot.id,
            v_lot."pointsRemaining");
    perform private.loyalty_insert_ledger(
      v_ledger_id, p_customer, v_lot."shopId", 'expire',
      -v_lot."pointsRemaining",
      -v_lot."pointsRemaining" * v_lot."pointValueRs",
      v_lot."saleId", null, 'Points expired', null, null, v_lot."expiresAt");
    v_total := v_total + v_lot."pointsRemaining";
  end loop;
  return v_total;
end $$;
revoke all on function private.loyalty_expire_due(text)
  from public, anon, authenticated;

/**
 * Consume points FIFO (earliest expiry first), recording allocations
 * under p_ledger_id. p_only_shop limits spending to lots earned in
 * that shop (sharedCustomers off). p_prefer_lot is drained first
 * (clawing back a specific earn). Shortfall either raises (redeem /
 * adjust) or becomes a negative lot (return clawback of spent points).
 * Returns the snapshot rupee value consumed.
 */
create or replace function private.loyalty_consume(
  p_customer text, p_points numeric, p_only_shop uuid,
  p_ledger_id text, p_prefer_lot text, p_allow_shortfall boolean,
  p_shortfall_value_rs numeric, p_shortfall_shop uuid)
returns numeric language plpgsql volatile security definer set search_path = '' as $$
declare
  v_lot public.loyalty_points_lots%rowtype;
  v_left numeric := p_points;
  v_take numeric;
  v_value numeric := 0;
begin
  for v_lot in
    select * from public.loyalty_points_lots
     where "customerId" = p_customer and "pointsRemaining" > 0
       and ("expiresAt" is null or "expiresAt" > now())
       and (p_only_shop is null or "shopId" = p_only_shop
            or id = p_prefer_lot)
     order by (id = p_prefer_lot) desc,
              "expiresAt" asc nulls last, "earnedAt" asc, id asc
     for update
  loop
    exit when v_left <= 0;
    v_take := least(v_left, v_lot."pointsRemaining");
    update public.loyalty_points_lots
       set "pointsRemaining" = "pointsRemaining" - v_take where id = v_lot.id;
    insert into public.loyalty_lot_allocations (id, "ledgerId", "lotId", points)
    values (gen_random_uuid()::text, p_ledger_id, v_lot.id, v_take);
    v_value := v_value + v_take * v_lot."pointValueRs";
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    if not p_allow_shortfall then
      raise exception 'Not enough Moon Points balance for this redemption.'
        using errcode = '22023';
    end if;
    insert into public.loyalty_points_lots (
      id, "customerId", "shopId", "sourceLedgerId",
      "pointsOriginal", "pointsRemaining", "pointValueRs",
      "earnedAt", "expiresAt")
    values (
      gen_random_uuid()::text, p_customer, p_shortfall_shop, p_ledger_id,
      -v_left, -v_left, coalesce(p_shortfall_value_rs, 1), now(), null);
    v_value := v_value + v_left * coalesce(p_shortfall_value_rs, 1);
  end if;
  return v_value;
end $$;
revoke all on function private.loyalty_consume(
  text, numeric, uuid, text, text, boolean, numeric, uuid)
  from public, anon, authenticated;

/** Put back exactly the lots a redeem/adjust-negative consumed. */
create or replace function private.loyalty_restore_allocations(
  p_ledger_id text)
returns numeric language plpgsql volatile security definer set search_path = '' as $$
declare v_value numeric;
begin
  update public.loyalty_points_lots l
     set "pointsRemaining" = l."pointsRemaining" + a.points
    from public.loyalty_lot_allocations a
   where a."ledgerId" = p_ledger_id and a."lotId" = l.id;
  select coalesce(sum(a.points * l."pointValueRs"), 0) into v_value
    from public.loyalty_lot_allocations a
    join public.loyalty_points_lots l on l.id = a."lotId"
   where a."ledgerId" = p_ledger_id;
  return v_value;
end $$;
revoke all on function private.loyalty_restore_allocations(text)
  from public, anon, authenticated;

/**
 * Reverse one posted ledger row (earn/redeem/adjust/expire) with an
 * opposite 'reverse' row. Caller checks admin + reason. Idempotent:
 * an already-reversed row returns its reversal id.
 */
create or replace function private.loyalty_reverse_ledger_row(
  p_row public.loyalty_ledger, p_reason text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reverse_id text := 'loyalty-reverse:' || p_row.id;
  v_value numeric := 0;
  v_lot public.loyalty_points_lots%rowtype;
begin
  if p_row."reversedByLedgerId" is not null then
    return p_row."reversedByLedgerId";
  end if;
  if p_row.type = 'reverse' then
    raise exception 'A reversal entry cannot itself be reversed.'
      using errcode = '22023';
  end if;
  perform private.loyalty_expire_due(p_row."customerId");

  if p_row.points > 0 then
    -- Claw back an earn / positive adjust: its own lot first, then
    -- FIFO, then a negative lot for points already spent.
    select * into v_lot from public.loyalty_points_lots
     where "sourceLedgerId" = p_row.id limit 1;
    v_value := private.loyalty_consume(
      p_row."customerId", p_row.points, null, v_reverse_id,
      v_lot.id, true,
      case when p_row.points <> 0 then abs(p_row."valueRs" / p_row.points) end,
      p_row."shopId");
  elsif p_row.points < 0 then
    -- Restore a redeem / negative adjust / expiry to its lots. An
    -- expired lot restored this way expires again on next touch.
    v_value := private.loyalty_restore_allocations(p_row.id);
  end if;

  perform private.loyalty_insert_ledger(
    v_reverse_id, p_row."customerId", p_row."shopId", 'reverse',
    -p_row.points, -sign(p_row.points) * abs(v_value),
    p_row."saleId", p_row."settingsId",
    'Reversal of ' || p_row.type || ' entry', p_reason, p_row.id, null);
  update public.loyalty_ledger
     set "reversedByLedgerId" = v_reverse_id where id = p_row.id;
  return v_reverse_id;
end $$;
revoke all on function private.loyalty_reverse_ledger_row(public.loyalty_ledger, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Settings RPCs
-- ---------------------------------------------------------------------
/** Effective settings for this shop (cashier POS preview included). */
create or replace function public.loyalty_get_settings(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_row public.loyalty_settings%rowtype;
begin
  perform private.loyalty_require_member(p_shop_id);
  v_row := private.loyalty_settings_row(p_shop_id, now());
  return jsonb_build_object(
    'settings', private.loyalty_settings_json(v_row),
    'enabledForShop', private.loyalty_shop_enabled(v_row, p_shop_id));
end $$;
revoke all on function public.loyalty_get_settings(uuid) from public, anon;
grant execute on function public.loyalty_get_settings(uuid) to authenticated;

/**
 * Save a new settings version (admin). p_scope 'global' applies to
 * both shops; 'shop' is this shop's override. Existing points keep
 * their earned value/expiry; new rules apply from p_effective_from.
 */
create or replace function public.loyalty_save_settings(
  p_shop_id uuid, p_settings jsonb,
  p_effective_from timestamptz default null,
  p_scope text default 'global', p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_scope_shop uuid := case when p_scope = 'shop' then p_shop_id end;
  v_base public.loyalty_settings%rowtype;
  v_new public.loyalty_settings%rowtype;
  v_effective timestamptz := coalesce(p_effective_from, now());
begin
  perform private.loyalty_require_admin(p_shop_id);
  if p_scope not in ('global', 'shop') then
    raise exception 'Settings scope must be global or shop.' using errcode = '22023';
  end if;
  v_base := private.loyalty_settings_row(p_shop_id, now());
  v_new := private.loyalty_settings_from_json(p_settings, v_base);
  v_new.id := gen_random_uuid()::text;
  v_new."shopId" := v_scope_shop;
  v_new."effectiveFrom" := v_effective;
  select coalesce(max(version), 0) + 1 into v_new.version
    from public.loyalty_settings
   where "shopId" is not distinct from v_scope_shop;
  insert into public.loyalty_settings (
    id, "shopId", version, "effectiveFrom", enabled, "sharedCustomers",
    "fullRefillMl", "refillPricePerMl", "pointsPerMl", "refillPercent",
    "servicePercent", "bottlePercent", "coilPercent", "devicePercent",
    "otherPercent", "pointValueRs", "freeRefillThresholdPoints",
    "minRedeemPoints", "maxRedeemPercent", "expiryMonths",
    "refillEnabled", "serviceEnabled", "bottleEnabled", "coilEnabled",
    "deviceEnabled", "otherEnabled", "enabledShopIds",
    "actorName", "createdBy")
  values (
    v_new.id, v_new."shopId", v_new.version, v_new."effectiveFrom",
    v_new.enabled, v_new."sharedCustomers", v_new."fullRefillMl",
    v_new."refillPricePerMl", v_new."pointsPerMl", v_new."refillPercent",
    v_new."servicePercent", v_new."bottlePercent", v_new."coilPercent",
    v_new."devicePercent", v_new."otherPercent", v_new."pointValueRs",
    v_new."freeRefillThresholdPoints", v_new."minRedeemPoints",
    v_new."maxRedeemPercent", v_new."expiryMonths", v_new."refillEnabled",
    v_new."serviceEnabled", v_new."bottleEnabled", v_new."coilEnabled",
    v_new."deviceEnabled", v_new."otherEnabled", v_new."enabledShopIds",
    private.loyalty_actor(), auth.uid()::text);
  insert into public.loyalty_settings_audit (
    id, "settingsId", "shopId", action, "oldValue", "newValue", reason,
    "actorName", "createdBy")
  values (
    gen_random_uuid()::text, v_new.id, v_scope_shop, 'create',
    private.loyalty_settings_json(v_base),
    private.loyalty_settings_json(v_new), p_reason,
    private.loyalty_actor(), auth.uid()::text);
  return jsonb_build_object('status', 'applied',
    'settings', private.loyalty_settings_json(v_new));
end $$;
revoke all on function public.loyalty_save_settings(uuid, jsonb, timestamptz, text, text)
  from public, anon;
grant execute on function public.loyalty_save_settings(uuid, jsonb, timestamptz, text, text)
  to authenticated;

/**
 * Edit a settings version (admin, reason). Only a version that has
 * not taken effect yet can be edited; an effective/past version is
 * history — save a new version instead.
 */
create or replace function public.loyalty_update_settings_version(
  p_shop_id uuid, p_id text, p_settings jsonb,
  p_effective_from timestamptz default null, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.loyalty_settings%rowtype;
  v_new public.loyalty_settings%rowtype;
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to edit Moon Points settings.'
      using errcode = '22023';
  end if;
  select * into v_old from public.loyalty_settings where id = p_id for update;
  if not found then
    raise exception 'Moon Points settings version not found.' using errcode = '22023';
  end if;
  if v_old."effectiveFrom" <= now() then
    raise exception 'This settings version is already in effect and cannot be edited. Save a new version with a future effective date instead; existing points keep their earned value.'
      using errcode = '22023';
  end if;
  v_new := private.loyalty_settings_from_json(p_settings, v_old);
  update public.loyalty_settings set
    "effectiveFrom" = coalesce(p_effective_from, "effectiveFrom"),
    enabled = v_new.enabled, "sharedCustomers" = v_new."sharedCustomers",
    "fullRefillMl" = v_new."fullRefillMl",
    "refillPricePerMl" = v_new."refillPricePerMl",
    "pointsPerMl" = v_new."pointsPerMl",
    "refillPercent" = v_new."refillPercent",
    "servicePercent" = v_new."servicePercent",
    "bottlePercent" = v_new."bottlePercent",
    "coilPercent" = v_new."coilPercent",
    "devicePercent" = v_new."devicePercent",
    "otherPercent" = v_new."otherPercent",
    "pointValueRs" = v_new."pointValueRs",
    "freeRefillThresholdPoints" = v_new."freeRefillThresholdPoints",
    "minRedeemPoints" = v_new."minRedeemPoints",
    "maxRedeemPercent" = v_new."maxRedeemPercent",
    "expiryMonths" = v_new."expiryMonths",
    "refillEnabled" = v_new."refillEnabled",
    "serviceEnabled" = v_new."serviceEnabled",
    "bottleEnabled" = v_new."bottleEnabled",
    "coilEnabled" = v_new."coilEnabled",
    "deviceEnabled" = v_new."deviceEnabled",
    "otherEnabled" = v_new."otherEnabled",
    "enabledShopIds" = v_new."enabledShopIds",
    "actorName" = private.loyalty_actor(), "updatedAt" = now()
  where id = p_id
  returning * into v_new;
  insert into public.loyalty_settings_audit (
    id, "settingsId", "shopId", action, "oldValue", "newValue", reason,
    "actorName", "createdBy")
  values (
    gen_random_uuid()::text, p_id, v_old."shopId", 'update',
    private.loyalty_settings_json(v_old),
    private.loyalty_settings_json(v_new), p_reason,
    private.loyalty_actor(), auth.uid()::text);
  return jsonb_build_object('status', 'applied',
    'settings', private.loyalty_settings_json(v_new));
end $$;
revoke all on function public.loyalty_update_settings_version(uuid, text, jsonb, timestamptz, text)
  from public, anon;
grant execute on function public.loyalty_update_settings_version(uuid, text, jsonb, timestamptz, text)
  to authenticated;

/** Delete a not-yet-effective settings version (admin, reason). */
create or replace function public.loyalty_delete_settings_version(
  p_shop_id uuid, p_id text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_old public.loyalty_settings%rowtype;
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to delete Moon Points settings.'
      using errcode = '22023';
  end if;
  select * into v_old from public.loyalty_settings where id = p_id for update;
  if not found then
    raise exception 'Moon Points settings version not found.' using errcode = '22023';
  end if;
  if v_old."effectiveFrom" <= now() then
    raise exception 'This settings version is already in effect and cannot be deleted. Save a new version instead.'
      using errcode = '22023';
  end if;
  if v_old."shopId" is null and not exists (
       select 1 from public.loyalty_settings
        where "shopId" is null and id <> p_id) then
    raise exception 'The last global Moon Points settings version cannot be deleted.'
      using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row",
    "deletedBy", reason)
  values ('loyalty_settings', p_id, v_old."shopId", to_jsonb(v_old),
          auth.uid(), p_reason);
  insert into public.loyalty_settings_audit (
    id, "settingsId", "shopId", action, "oldValue", "newValue", reason,
    "actorName", "createdBy")
  values (
    gen_random_uuid()::text, p_id, v_old."shopId", 'delete',
    private.loyalty_settings_json(v_old), null, p_reason,
    private.loyalty_actor(), auth.uid()::text);
  delete from public.loyalty_settings where id = p_id;
  return jsonb_build_object('status', 'deleted', 'id', p_id);
end $$;
revoke all on function public.loyalty_delete_settings_version(uuid, text, text)
  from public, anon;
grant execute on function public.loyalty_delete_settings_version(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- Customer RPCs (shared across both shops)
-- ---------------------------------------------------------------------
/** POS lookup by mobile number or QR code. Cashier allowed. */
create or replace function public.loyalty_lookup_customer(
  p_shop_id uuid, p_query text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
  v_mobile text := private.loyalty_normalize_mobile(v_query);
  v_customer public.loyalty_customers%rowtype;
  v_settings public.loyalty_settings%rowtype;
begin
  perform private.loyalty_require_member(p_shop_id);
  select * into v_customer from public.loyalty_customers
   where upper("qrCode") = upper(v_query)
      or (v_mobile is not null and "mobileNormalized" = v_mobile)
   limit 1;
  v_settings := private.loyalty_settings_row(p_shop_id, now());
  if not found then
    return jsonb_build_object('found', false, 'customer', null,
      'settings', private.loyalty_settings_json(v_settings),
      'enabledForShop', private.loyalty_shop_enabled(v_settings, p_shop_id));
  end if;
  perform private.loyalty_expire_due(v_customer.id);
  return jsonb_build_object('found', true,
    'customer', private.loyalty_customer_json(v_customer.id),
    'settings', private.loyalty_settings_json(v_settings),
    'enabledForShop', private.loyalty_shop_enabled(v_settings, p_shop_id));
end $$;
revoke all on function public.loyalty_lookup_customer(uuid, text)
  from public, anon;
grant execute on function public.loyalty_lookup_customer(uuid, text)
  to authenticated;

/** Create a shared Moon Points customer. Cashier allowed. */
create or replace function public.loyalty_create_customer(
  p_shop_id uuid, p_name text, p_mobile text,
  p_email text default null, p_pin text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_mobile text := private.loyalty_normalize_mobile(p_mobile);
  v_existing public.loyalty_customers%rowtype;
  v_id text := gen_random_uuid()::text;
  v_qr text;
  v_settings public.loyalty_settings%rowtype;
begin
  perform private.loyalty_require_member(p_shop_id);
  if coalesce(btrim(coalesce(p_name, '')), '') = '' then
    raise exception 'Customer name is required.' using errcode = '22023';
  end if;
  if v_mobile is null then
    raise exception 'Enter a valid mobile number (e.g. 0300-1234567).'
      using errcode = '22023';
  end if;
  if p_pin is not null and btrim(p_pin) <> ''
     and btrim(p_pin) !~ '^\d{4,6}$' then
    raise exception 'PIN must be 4 to 6 digits.' using errcode = '22023';
  end if;
  select * into v_existing from public.loyalty_customers
   where "mobileNormalized" = v_mobile;
  if found then
    raise exception 'A Moon Points customer with this mobile already exists: % (%). Look them up instead of creating a duplicate.',
      v_existing.name, v_existing."qrCode" using errcode = '22023';
  end if;
  loop
    v_qr := 'MP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    exit when not exists (
      select 1 from public.loyalty_customers where "qrCode" = v_qr);
  end loop;
  insert into public.loyalty_customers (
    id, name, "mobileNormalized", "mobileDisplay", email, "qrCode",
    "pinHash", "createdShopId", "actorName", "createdBy")
  values (
    v_id, btrim(p_name), v_mobile, btrim(p_mobile),
    nullif(btrim(coalesce(p_email, '')), ''), v_qr,
    case when coalesce(btrim(coalesce(p_pin, '')), '') = '' then null
         else extensions.crypt(btrim(p_pin), extensions.gen_salt('bf')) end,
    p_shop_id, private.loyalty_actor(), auth.uid()::text);
  v_settings := private.loyalty_settings_row(p_shop_id, now());
  return jsonb_build_object('status', 'applied', 'found', true,
    'customer', private.loyalty_customer_json(v_id),
    'settings', private.loyalty_settings_json(v_settings),
    'enabledForShop', private.loyalty_shop_enabled(v_settings, p_shop_id));
end $$;
revoke all on function public.loyalty_create_customer(uuid, text, text, text, text)
  from public, anon;
grant execute on function public.loyalty_create_customer(uuid, text, text, text, text)
  to authenticated;

/**
 * Edit a customer (admin, reason). p_pin null keeps the PIN, ''
 * clears it, digits set a new one. QR code never changes.
 */
create or replace function public.loyalty_update_customer(
  p_shop_id uuid, p_id text, p_name text, p_mobile text,
  p_email text default null, p_pin text default null,
  p_is_active boolean default null, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.loyalty_customers%rowtype;
  v_mobile text := private.loyalty_normalize_mobile(p_mobile);
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to edit a Moon Points customer.'
      using errcode = '22023';
  end if;
  select * into v_old from public.loyalty_customers where id = p_id for update;
  if not found then
    raise exception 'Moon Points customer not found.' using errcode = '22023';
  end if;
  if coalesce(btrim(coalesce(p_name, '')), '') = '' then
    raise exception 'Customer name is required.' using errcode = '22023';
  end if;
  if v_mobile is null then
    raise exception 'Enter a valid mobile number (e.g. 0300-1234567).'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.loyalty_customers
              where "mobileNormalized" = v_mobile and id <> p_id) then
    raise exception 'Another Moon Points customer already uses this mobile number.'
      using errcode = '22023';
  end if;
  if p_pin is not null and btrim(p_pin) <> ''
     and btrim(p_pin) !~ '^\d{4,6}$' then
    raise exception 'PIN must be 4 to 6 digits.' using errcode = '22023';
  end if;
  update public.loyalty_customers set
    name = btrim(p_name),
    "mobileNormalized" = v_mobile,
    "mobileDisplay" = btrim(p_mobile),
    email = nullif(btrim(coalesce(p_email, '')), ''),
    "pinHash" = case
      when p_pin is null then "pinHash"
      when btrim(p_pin) = '' then null
      else extensions.crypt(btrim(p_pin), extensions.gen_salt('bf')) end,
    "isActive" = coalesce(p_is_active, "isActive"),
    "actorName" = private.loyalty_actor(), "updatedAt" = now()
  where id = p_id;
  return jsonb_build_object('status', 'applied',
    'customer', private.loyalty_customer_json(p_id));
end $$;
revoke all on function public.loyalty_update_customer(uuid, text, text, text, text, text, boolean, text)
  from public, anon;
grant execute on function public.loyalty_update_customer(uuid, text, text, text, text, text, boolean, text)
  to authenticated;

/**
 * Delete a customer (admin, reason). Blocked once any points history
 * exists — deactivate instead so the ledger stays auditable.
 */
create or replace function public.loyalty_delete_customer(
  p_shop_id uuid, p_id text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.loyalty_customers%rowtype;
  v_entries integer;
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to delete a Moon Points customer.'
      using errcode = '22023';
  end if;
  select * into v_old from public.loyalty_customers where id = p_id for update;
  if not found then
    raise exception 'Moon Points customer not found.' using errcode = '22023';
  end if;
  select count(*) into v_entries from public.loyalty_ledger
   where "customerId" = p_id;
  if v_entries > 0 then
    raise exception 'This customer has % Moon Points ledger entr% and cannot be deleted. Deactivate them instead so the points history stays auditable.',
      v_entries, case when v_entries = 1 then 'y' else 'ies' end
      using errcode = '22023';
  end if;
  delete from public.loyalty_points_lots where "customerId" = p_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row",
    "deletedBy", reason)
  values ('loyalty_customers', p_id, p_shop_id,
          to_jsonb(v_old) - 'pinHash', auth.uid(), p_reason);
  delete from public.loyalty_customers where id = p_id;
  return jsonb_build_object('status', 'deleted', 'id', p_id);
end $$;
revoke all on function public.loyalty_delete_customer(uuid, text, text)
  from public, anon;
grant execute on function public.loyalty_delete_customer(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- Sale earn/redeem, atomic with process_checkout
-- ---------------------------------------------------------------------
/**
 * process_checkout + Moon Points in one transaction. p_loyalty:
 * {customerId, redeemPoints, redeemValueRs, freeRefill}. Points are
 * recomputed here from the sale items and payment legs under the
 * settings effective at the sale date; the client's redeem value
 * must match, and the sale total must be gross - redeem value.
 */
create or replace function public.process_checkout_with_loyalty(
  p_shop_id text,
  p_sale_data jsonb,
  p_product_updates jsonb,
  p_bottle_updates jsonb,
  p_inventory_logs jsonb,
  p_customer_id text default null,
  p_credit_increment numeric default 0,
  p_loyalty jsonb default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_shop uuid;
  v_sale_id text := p_sale_data->>'id';
  v_customer_id text := nullif(btrim(coalesce(p_loyalty->>'customerId', '')), '');
  v_customer public.loyalty_customers%rowtype;
  v_settings public.loyalty_settings%rowtype;
  v_sale_date timestamptz;
  v_items jsonb := case when jsonb_typeof(p_sale_data->'items') = 'array'
                        then p_sale_data->'items' else '[]'::jsonb end;
  v_item jsonb;
  v_gross numeric := 0;
  v_payable numeric := coalesce((p_sale_data->>'totalAmount')::numeric, 0);
  v_redeem_points numeric := coalesce((p_loyalty->>'redeemPoints')::numeric, 0);
  v_redeem_value numeric := coalesce((p_loyalty->>'redeemValueRs')::numeric, 0);
  v_free_refill boolean := coalesce((p_loyalty->>'freeRefill')::boolean, false);
  v_balance numeric;
  v_cap_value numeric;
  v_pm text := lower(btrim(coalesce(p_sale_data->>'paymentMethod', '')));
  v_paid numeric := 0;
  v_fraction numeric := 0;
  v_raw_earn numeric := 0;
  v_earn numeric := 0;
  v_category text;
  v_sale_type text;
  v_line_total numeric;
  v_result jsonb;
  v_redeem_ledger_id text;
  v_earn_ledger_id text;
  v_expires timestamptz;
begin
  begin
    v_shop := p_shop_id::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid shop id' using errcode = '22023';
  end;
  perform private.loyalty_require_member(v_shop);

  if v_customer_id is null then
    return public.process_checkout(p_shop_id, p_sale_data, p_product_updates,
      p_bottle_updates, p_inventory_logs, p_customer_id, p_credit_increment);
  end if;

  -- Already posted with points: a sync retry is a no-op.
  if exists (select 1 from public.loyalty_ledger
              where "saleId" = v_sale_id and type in ('earn','redeem')) then
    return jsonb_build_object('status', 'duplicate', 'saleId', v_sale_id,
      'loyalty', jsonb_build_object('customerId', v_customer_id));
  end if;

  select * into v_customer from public.loyalty_customers
   where id = v_customer_id for update;
  if not found then
    raise exception 'Moon Points customer not found. Look the customer up again before checkout.'
      using errcode = '22023';
  end if;
  if not v_customer."isActive" then
    raise exception 'This Moon Points customer is deactivated.' using errcode = '22023';
  end if;

  -- No points on employee allowance sales.
  if nullif(btrim(coalesce(p_sale_data->>'customerId', '')), '') is not null
     and exists (select 1 from public.employee_allowances
                  where "shopId" = v_shop and "isActive"
                    and "customerId" = p_sale_data->>'customerId') then
    raise exception 'Moon Points cannot be earned or redeemed on an employee allowance sale.'
      using errcode = '22023';
  end if;

  v_sale_date := coalesce(
    case when p_sale_data->>'saleDate' ~ '^\d{4}-\d{2}-\d{2}'
         then (p_sale_data->>'saleDate')::timestamptz end, now());
  v_settings := private.loyalty_settings_row(v_shop, v_sale_date);
  if not private.loyalty_shop_enabled(v_settings, v_shop) then
    raise exception 'Moon Points is switched off for this shop.'
      using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(v_items) loop
    v_gross := v_gross + coalesce((v_item->>'totalPrice')::numeric,
      coalesce((v_item->>'unitPrice')::numeric, 0)
        * coalesce((v_item->>'quantity')::numeric, 0));
  end loop;

  perform private.loyalty_expire_due(v_customer_id);
  v_balance := private.loyalty_balance(v_customer_id);

  -- Redemption validation (mirror of moonPointsCalc.checkRedemption).
  if v_free_refill then
    if jsonb_array_length(v_items) <> 1
       or lower(btrim(coalesce(v_items->0->>'saleType', ''))) <> 'refill'
       or coalesce((v_items->0->>'quantity')::numeric, 0) <> 1
       or abs(coalesce((v_items->0->>'refillAmount')::numeric, 0)
              - v_settings."fullRefillMl") > 0.000001 then
      raise exception 'Free refill needs a cart of exactly one %ml refill.',
        v_settings."fullRefillMl" using errcode = '22023';
    end if;
    if v_balance < v_settings."freeRefillThresholdPoints" then
      raise exception 'Free refill needs % points; balance is %.',
        v_settings."freeRefillThresholdPoints", v_balance
        using errcode = '22023';
    end if;
    v_redeem_points := v_settings."freeRefillThresholdPoints";
    v_redeem_value := v_gross;
  elsif v_redeem_points > 0 then
    if v_redeem_points <> trunc(v_redeem_points) then
      raise exception 'Redeemed points must be a whole number.'
        using errcode = '22023';
    end if;
    if v_redeem_points < v_settings."minRedeemPoints" then
      raise exception 'Minimum redemption is % points.',
        v_settings."minRedeemPoints" using errcode = '22023';
    end if;
    if v_redeem_points > v_balance then
      raise exception 'Moon Points balance is % points.', v_balance
        using errcode = '22023';
    end if;
    v_cap_value := floor(v_gross * v_settings."maxRedeemPercent" / 100);
    if v_redeem_points * v_settings."pointValueRs" > v_cap_value then
      raise exception 'At most % percent of this bill (Rs %) can be paid with points.',
        v_settings."maxRedeemPercent", v_cap_value using errcode = '22023';
    end if;
    if abs(v_redeem_value
           - v_redeem_points * v_settings."pointValueRs") > 0.5 then
      raise exception 'Moon Points value changed since this sale was made (now Rs % per point). Re-check the bill before syncing.',
        v_settings."pointValueRs" using errcode = '22023';
    end if;
    v_redeem_value := v_redeem_points * v_settings."pointValueRs";
  else
    v_redeem_points := 0;
    v_redeem_value := 0;
  end if;

  if abs(v_payable - (v_gross - v_redeem_value)) > 0.5 then
    raise exception 'Bill total Rs % does not match items Rs % minus Moon Points Rs %.',
      v_payable, v_gross, v_redeem_value using errcode = '22023';
  end if;

  -- Earn: paid cash/online fraction only (credit + redeemed earn 0).
  v_paid := case v_pm
    when 'cash' then v_payable
    when 'online' then v_payable
    when 'split' then coalesce((p_sale_data->'splitAmounts'->>'cash')::numeric, 0)
                    + coalesce((p_sale_data->'splitAmounts'->>'online')::numeric, 0)
    else 0 end;
  v_fraction := case when v_gross > 0
                     then least(1, greatest(0, v_paid / v_gross)) else 0 end;
  if v_fraction > 0 then
    for v_item in select * from jsonb_array_elements(v_items) loop
      v_sale_type := lower(btrim(coalesce(v_item->>'saleType', '')));
      v_category := lower(btrim(coalesce(v_item->>'category', '')));
      v_line_total := coalesce((v_item->>'totalPrice')::numeric,
        coalesce((v_item->>'unitPrice')::numeric, 0)
          * coalesce((v_item->>'quantity')::numeric, 0));
      if v_sale_type = 'refill' then
        if v_settings."refillEnabled" then
          v_raw_earn := v_raw_earn
            + coalesce((v_item->>'refillAmount')::numeric, 0)
            * coalesce((v_item->>'quantity')::numeric, 0)
            * v_settings."pointsPerMl";
        end if;
      elsif v_category in ('service', 'services') then
        if v_settings."serviceEnabled" then
          v_raw_earn := v_raw_earn + v_line_total * v_settings."servicePercent" / 100;
        end if;
      elsif v_sale_type = 'full_bottle'
         or v_category in ('e-liquid', 'bottle', 'flavour', 'flavor') then
        if v_settings."bottleEnabled" then
          v_raw_earn := v_raw_earn + v_line_total * v_settings."bottlePercent" / 100;
        end if;
      elsif v_category in ('coil', 'coils', 'pod', 'pods') then
        if v_settings."coilEnabled" then
          v_raw_earn := v_raw_earn + v_line_total * v_settings."coilPercent" / 100;
        end if;
      elsif v_category in ('device', 'devices') then
        if v_settings."deviceEnabled" then
          v_raw_earn := v_raw_earn + v_line_total * v_settings."devicePercent" / 100;
        end if;
      elsif v_settings."otherEnabled" then
        v_raw_earn := v_raw_earn + v_line_total * v_settings."otherPercent" / 100;
      end if;
    end loop;
    v_earn := floor(v_raw_earn * v_fraction + 0.000000001);
  end if;

  -- The sale itself (stock, credit, cash/online legs). A duplicate
  -- sale with no points posted yet falls through and completes the
  -- points posting below; with points posted it returned above.
  v_result := public.process_checkout(p_shop_id, p_sale_data, p_product_updates,
    p_bottle_updates, p_inventory_logs, p_customer_id, p_credit_increment);

  if v_redeem_points > 0 then
    v_redeem_ledger_id := 'loyalty-redeem:' || v_sale_id;
    perform private.loyalty_consume(
      v_customer_id, v_redeem_points,
      case when v_settings."sharedCustomers" then null else v_shop end,
      v_redeem_ledger_id, null, false, null, null);
    perform private.loyalty_insert_ledger(
      v_redeem_ledger_id, v_customer_id, v_shop, 'redeem',
      -v_redeem_points, -v_redeem_value, v_sale_id, v_settings.id,
      case when v_free_refill then 'Free refill redeemed'
           else 'Points redeemed on sale #' || upper(right(v_sale_id, 6)) end,
      null, null, null);
  end if;

  if v_earn > 0 then
    v_earn_ledger_id := 'loyalty-earn:' || v_sale_id;
    v_expires := v_sale_date
      + (v_settings."expiryMonths" || ' months')::interval;
    insert into public.loyalty_points_lots (
      id, "customerId", "shopId", "sourceLedgerId", "saleId",
      "pointsOriginal", "pointsRemaining", "pointValueRs",
      "earnedAt", "expiresAt")
    values (
      gen_random_uuid()::text, v_customer_id, v_shop, v_earn_ledger_id,
      v_sale_id, v_earn, v_earn, v_settings."pointValueRs",
      v_sale_date, v_expires);
    perform private.loyalty_insert_ledger(
      v_earn_ledger_id, v_customer_id, v_shop, 'earn',
      v_earn, v_earn * v_settings."pointValueRs", v_sale_id,
      v_settings.id,
      'Points earned on sale #' || upper(right(v_sale_id, 6)),
      null, null, v_expires);
  end if;

  update public.sales set
    "loyaltyCustomerId" = v_customer_id,
    "loyaltyGrossAmount" = v_gross,
    "loyaltyRedeemPoints" = v_redeem_points,
    "loyaltyRedeemValue" = v_redeem_value,
    "loyaltyEarnPoints" = v_earn
  where id = v_sale_id and "shopId" = v_shop;

  return coalesce(v_result, '{}'::jsonb) || jsonb_build_object(
    'loyalty', jsonb_build_object(
      'customerId', v_customer_id,
      'earnPoints', v_earn,
      'redeemPoints', v_redeem_points,
      'redeemValue', v_redeem_value,
      'balancePoints', private.loyalty_balance(v_customer_id),
      'balanceValue', private.loyalty_balance_value(v_customer_id)));
end $$;
revoke all on function public.process_checkout_with_loyalty(
  text, jsonb, jsonb, jsonb, jsonb, text, numeric, jsonb) from public, anon;
grant execute on function public.process_checkout_with_loyalty(
  text, jsonb, jsonb, jsonb, jsonb, text, numeric, jsonb) to authenticated;

/** Manual points adjustment (admin only, reason; cashier never). */
create or replace function public.loyalty_adjust_points(
  p_shop_id uuid, p_customer_id text, p_points numeric, p_reason text,
  p_expiry_months numeric default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_settings public.loyalty_settings%rowtype;
  v_ledger_id text := gen_random_uuid()::text;
  v_expires timestamptz;
  v_value numeric;
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to adjust Moon Points.'
      using errcode = '22023';
  end if;
  if p_points is null or p_points = 0 or p_points <> trunc(p_points) then
    raise exception 'Adjustment must be a non-zero whole number of points.'
      using errcode = '22023';
  end if;
  if not exists (select 1 from public.loyalty_customers
                  where id = p_customer_id) then
    raise exception 'Moon Points customer not found.' using errcode = '22023';
  end if;
  perform private.loyalty_expire_due(p_customer_id);
  v_settings := private.loyalty_settings_row(p_shop_id, now());
  if p_points > 0 then
    v_expires := now() + (coalesce(p_expiry_months, v_settings."expiryMonths")
                          || ' months')::interval;
    insert into public.loyalty_points_lots (
      id, "customerId", "shopId", "sourceLedgerId",
      "pointsOriginal", "pointsRemaining", "pointValueRs",
      "earnedAt", "expiresAt")
    values (
      gen_random_uuid()::text, p_customer_id, p_shop_id, v_ledger_id,
      p_points, p_points, v_settings."pointValueRs", now(), v_expires);
    v_value := p_points * v_settings."pointValueRs";
  else
    if private.loyalty_balance(p_customer_id) < -p_points then
      raise exception 'Adjustment exceeds the customer balance of % points.',
        private.loyalty_balance(p_customer_id) using errcode = '22023';
    end if;
    v_value := private.loyalty_consume(
      p_customer_id, -p_points, null, v_ledger_id, null, false, null, null);
  end if;
  perform private.loyalty_insert_ledger(
    v_ledger_id, p_customer_id, p_shop_id, 'adjust',
    p_points, sign(p_points) * abs(v_value), null, v_settings.id,
    'Manual adjustment by admin', p_reason, null, v_expires);
  return jsonb_build_object('status', 'applied', 'ledgerId', v_ledger_id,
    'customer', private.loyalty_customer_json(p_customer_id));
end $$;
revoke all on function public.loyalty_adjust_points(uuid, text, numeric, text, numeric)
  from public, anon;
grant execute on function public.loyalty_adjust_points(uuid, text, numeric, text, numeric)
  to authenticated;

/** Reverse one ledger entry (admin, reason). */
create or replace function public.loyalty_reverse_ledger(
  p_shop_id uuid, p_ledger_id text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.loyalty_ledger%rowtype;
  v_reverse_id text;
begin
  perform private.loyalty_require_admin(p_shop_id);
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'A reason is required to reverse a Moon Points entry.'
      using errcode = '22023';
  end if;
  select * into v_row from public.loyalty_ledger
   where id = p_ledger_id for update;
  if not found then
    raise exception 'Moon Points ledger entry not found.' using errcode = '22023';
  end if;
  v_reverse_id := private.loyalty_reverse_ledger_row(v_row, p_reason);
  return jsonb_build_object('status', 'applied',
    'reverseLedgerId', v_reverse_id,
    'customer', private.loyalty_customer_json(v_row."customerId"));
end $$;
revoke all on function public.loyalty_reverse_ledger(uuid, text, text)
  from public, anon;
grant execute on function public.loyalty_reverse_ledger(uuid, text, text)
  to authenticated;

/**
 * Reverse every points movement of a sale (return / sale delete).
 * Admin only, idempotent: no unreversed entries = nothing to do.
 */
create or replace function public.loyalty_reverse_sale(
  p_shop_id uuid, p_sale_id text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.loyalty_ledger%rowtype;
  v_count integer := 0;
  v_customer text;
begin
  perform private.loyalty_require_admin(p_shop_id);
  for v_row in
    select * from public.loyalty_ledger
     where "saleId" = p_sale_id and type in ('earn','redeem')
       and "reversedByLedgerId" is null
     order by case type when 'earn' then 0 else 1 end, "createdAt"
     for update
  loop
    perform private.loyalty_reverse_ledger_row(
      v_row, coalesce(nullif(btrim(coalesce(p_reason, '')), ''),
                      'Sale returned/deleted'));
    v_customer := v_row."customerId";
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object(
    'status', case when v_count > 0 then 'applied' else 'nothing' end,
    'reversedEntries', v_count,
    'customer', case when v_customer is null then null
                     else private.loyalty_customer_json(v_customer) end);
end $$;
revoke all on function public.loyalty_reverse_sale(uuid, text, text)
  from public, anon;
grant execute on function public.loyalty_reverse_sale(uuid, text, text)
  to authenticated;

/** Expiry sweep for every customer (admin; lazy expiry also runs). */
create or replace function public.loyalty_expire_due_all(p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_customer text;
  v_total numeric := 0;
  v_customers integer := 0;
begin
  perform private.loyalty_require_admin(p_shop_id);
  for v_customer in
    select distinct "customerId" from public.loyalty_points_lots
     where "pointsRemaining" > 0 and "expiresAt" is not null
       and "expiresAt" <= now()
  loop
    v_total := v_total + private.loyalty_expire_due(v_customer);
    v_customers := v_customers + 1;
  end loop;
  return jsonb_build_object('status', 'applied',
    'expiredPoints', v_total, 'customers', v_customers);
end $$;
revoke all on function public.loyalty_expire_due_all(uuid) from public, anon;
grant execute on function public.loyalty_expire_due_all(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Admin overview: customers, ledger, liability per shop, settings
-- ---------------------------------------------------------------------
create or replace function public.loyalty_admin_overview(p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_settings public.loyalty_settings%rowtype;
  v_customer text;
begin
  perform private.loyalty_require_admin(p_shop_id);
  -- Bring expiry up to date before reporting liability.
  for v_customer in
    select distinct "customerId" from public.loyalty_points_lots
     where "pointsRemaining" > 0 and "expiresAt" is not null
       and "expiresAt" <= now()
  loop
    perform private.loyalty_expire_due(v_customer);
  end loop;
  v_settings := private.loyalty_settings_row(p_shop_id, now());
  return jsonb_build_object(
    'settings', private.loyalty_settings_json(v_settings),
    'enabledForShop', private.loyalty_shop_enabled(v_settings, p_shop_id),
    'customers', coalesce((
      select jsonb_agg(private.loyalty_customer_json(c.id)
                       order by c."createdAt" desc)
        from public.loyalty_customers c), '[]'::jsonb),
    'ledger', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb order by x."createdAt" desc)
        from (
          select l.id, l."customerId", c.name as "customerName",
                 l."shopId",
                 coalesce(s."shopName", 'Moon Vapes') as "shopName",
                 l.type, l.points, l."valueRs", l."balanceAfter",
                 l."saleId", l.description, l.reason,
                 l."reversesLedgerId", l."reversedByLedgerId",
                 l."expiresAt", l."actorName", l."createdAt"
            from public.loyalty_ledger l
            join public.loyalty_customers c on c.id = l."customerId"
            left join public.settings s on s."shopId" = l."shopId"
           order by l."createdAt" desc
           limit 300) x), '[]'::jsonb),
    'liabilityByShop', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb)
        from (
          select l."shopId",
                 coalesce(s."shopName", 'Moon Vapes') as "shopName",
                 coalesce(sum(l."pointsRemaining"), 0) as "outstandingPoints",
                 coalesce(sum(l."pointsRemaining" * l."pointValueRs"), 0)
                   as "outstandingValue",
                 count(distinct l."customerId") as customers
            from public.loyalty_points_lots l
            left join public.settings s on s."shopId" = l."shopId"
           where l."pointsRemaining" <> 0
             and (l."pointsRemaining" < 0 or l."expiresAt" is null
                  or l."expiresAt" > now())
           group by l."shopId", s."shopName") x), '[]'::jsonb),
    'totalsByShop', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb)
        from (
          select l."shopId",
                 coalesce(s."shopName", 'Moon Vapes') as "shopName",
                 coalesce(sum(l.points) filter (where l.type = 'earn'), 0)
                   as "issuedPoints",
                 coalesce(-sum(l.points) filter (where l.type = 'redeem'), 0)
                   as "redeemedPoints",
                 coalesce(-sum(l.points) filter (where l.type = 'expire'), 0)
                   as "expiredPoints",
                 coalesce(sum(l.points) filter (where l.type = 'adjust'), 0)
                   as "adjustedPoints",
                 coalesce(sum(l.points) filter (where l.type = 'reverse'), 0)
                   as "reversedPoints"
            from public.loyalty_ledger l
            left join public.settings s on s."shopId" = l."shopId"
           group by l."shopId", s."shopName") x), '[]'::jsonb),
    'settingsVersions', coalesce((
      select jsonb_agg(private.loyalty_settings_json(v)
                       order by v."effectiveFrom" desc, v."createdAt" desc)
        from public.loyalty_settings v), '[]'::jsonb),
    'settingsAudit', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb order by x."createdAt" desc)
        from (
          select id, "settingsId", "shopId", action, "oldValue",
                 "newValue", reason, "actorName", "createdAt"
            from public.loyalty_settings_audit
           order by "createdAt" desc limit 50) x), '[]'::jsonb));
end $$;
revoke all on function public.loyalty_admin_overview(uuid) from public, anon;
grant execute on function public.loyalty_admin_overview(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Website customer portal login (anon key, PIN verified server-side)
-- ---------------------------------------------------------------------
create or replace function public.loyalty_portal_login(
  p_mobile text, p_pin text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_mobile text := private.loyalty_normalize_mobile(p_mobile);
  v_customer public.loyalty_customers%rowtype;
  v_settings public.loyalty_settings%rowtype;
  v_balance numeric;
  v_threshold numeric;
  v_stamps integer;
  v_attempts public.loyalty_portal_attempts%rowtype;
  v_found boolean;
begin
  -- Locked mobiles get the same generic error, even with the right
  -- PIN; attempts during the lock do not extend it.
  select * into v_attempts from public.loyalty_portal_attempts
   where "mobileNormalized" = v_mobile;
  if found and v_attempts."lockedUntil" is not null
     and v_attempts."lockedUntil" > now() then
    return jsonb_build_object('error', 'Invalid mobile or PIN');
  end if;
  select * into v_customer from public.loyalty_customers
   where "mobileNormalized" = v_mobile;
  v_found := found;
  if not v_found or not v_customer."isActive"
     or v_customer."pinHash" is null
     or extensions.crypt(coalesce(p_pin, ''), v_customer."pinHash")
        is distinct from v_customer."pinHash" then
    -- Count the failure (returned error, so this commits): 5 failures
    -- within 15 minutes locks the mobile for 15 minutes.
    insert into public.loyalty_portal_attempts as a
      ("mobileNormalized", "failedAttempts", "lockedUntil",
       "lastFailedAt", "updatedAt")
    values (v_mobile, 1, null, now(), now())
    on conflict ("mobileNormalized") do update set
      "failedAttempts" = case
        when a."lastFailedAt" is null
          or a."lastFailedAt" < now() - interval '15 minutes'
          or (a."lockedUntil" is not null and a."lockedUntil" <= now())
        then 1 else a."failedAttempts" + 1 end,
      "lockedUntil" = case
        when (case
          when a."lastFailedAt" is null
            or a."lastFailedAt" < now() - interval '15 minutes'
            or (a."lockedUntil" is not null and a."lockedUntil" <= now())
          then 1 else a."failedAttempts" + 1 end) >= 5
        then now() + interval '15 minutes' else null end,
      "lastFailedAt" = now(),
      "updatedAt" = now();
    return jsonb_build_object('error', 'Invalid mobile or PIN');
  end if;
  delete from public.loyalty_portal_attempts
   where "mobileNormalized" = v_mobile;
  perform private.loyalty_expire_due(v_customer.id);
  v_settings := private.loyalty_settings_row(
    v_customer."createdShopId", now());
  v_balance := private.loyalty_balance(v_customer.id);
  v_threshold := v_settings."freeRefillThresholdPoints";
  v_stamps := least(10, greatest(0,
    floor(least(greatest(v_balance, 0), v_threshold)
          / nullif(v_threshold / 10, 0))::integer));
  return jsonb_build_object(
    'customer', jsonb_build_object(
      'name', v_customer.name,
      'mobile', v_customer."mobileNormalized",
      'qr_code', v_customer."qrCode"),
    'balance_points', v_balance,
    'balance_value', private.loyalty_balance_value(v_customer.id),
    'free_refill_threshold', v_threshold,
    'full_refill_ml', v_settings."fullRefillMl",
    'stamps_progress', jsonb_build_object(
      'points', least(greatest(v_balance, 0), v_threshold),
      'threshold', v_threshold,
      'stamps', v_stamps,
      'totalStamps', 10,
      'label', v_stamps || '/10'),
    'history', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc)
        from (
          select l."createdAt" as created_at,
                 coalesce(s."shopName", 'Moon Vapes') as shop,
                 l.type, l.points, l.description,
                 l."expiresAt" as expiry
            from public.loyalty_ledger l
            left join public.settings s on s."shopId" = l."shopId"
           where l."customerId" = v_customer.id
           order by l."createdAt" desc
           limit 50) x), '[]'::jsonb));
end $$;
revoke all on function public.loyalty_portal_login(text, text) from public;
grant execute on function public.loyalty_portal_login(text, text)
  to anon, authenticated;

commit;
